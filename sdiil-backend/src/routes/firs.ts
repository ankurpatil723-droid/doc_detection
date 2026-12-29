import { Router, Request, Response } from 'express';
import multer from 'multer';
import crypto from 'crypto';
import { supabaseAdmin } from '../lib/supabaseAdmin.js';
import { resolveUser, handleAuthError } from '../middleware/resolveUser.js';
import { getPristinePdfBuffer } from '../helpers/pdfTemplates.js';

export const firsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25MB max per file
  },
});

const ALLOWED_CATEGORIES = [
  'Theft',
  'Cybercrime',
  'Financial Fraud',
  'Missing Person',
  'Property Dispute',
  'Document Forgery',
  'Other',
] as const;

const ALLOWED_STATUSES = [
  'REGISTERED',
  'UNDER_INVESTIGATION',
  'CHARGESHEET_FILED',
  'CLOSED',
] as const;

const FIR_CREATOR_ROLES = ['ADMIN', 'SUPERVISOR', 'INVESTIGATOR', 'COURT_REGISTRAR'];
const FIR_REVIEWER_ROLES = ['ADMIN', 'SUPERVISOR', 'INVESTIGATOR'];
const PII_VISIBLE_ROLES = ['ADMIN', 'SUPERVISOR', 'INVESTIGATOR', 'PROSECUTOR'];

function maskContact(contact: string | null | undefined, userRole: string): string {
  if (!contact) return 'N/A';
  if (PII_VISIBLE_ROLES.includes(userRole)) return contact;
  if (contact.length <= 4) return '****';
  return `${contact.slice(0, 2)}${'*'.repeat(Math.max(4, contact.length - 4))}${contact.slice(-2)}`;
}

async function logFirAudit(
  userId: string,
  action: string,
  firId: string,
  caseId: string | null,
  ipAddress: string,
  metadata: Record<string, any>
) {
  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action,
    resource_type: 'fir',
    resource_id: firId,
    case_id: caseId,
    ip_address: ipAddress,
    metadata,
  });
}

/**
 * Helper to upload a PDF/file buffer to private Storage and register documents + document_versions + blockchain_events.
 */
async function storeFirDocument(params: {
  caseId: string;
  userId: string;
  title: string;
  docType: string;
  sensitivityLevel: 'A' | 'B' | 'C';
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}) {
  const fileHash = crypto.createHash('sha256').update(params.buffer).digest('hex');
  const documentId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const storagePath = `case_docs/${params.caseId}/${documentId}/v1/${params.fileName}`;

  const { error: storageErr } = await supabaseAdmin.storage
    .from('case-documents')
    .upload(storagePath, params.buffer, {
      contentType: params.mimeType || 'application/pdf',
      upsert: true,
    });

  if (storageErr) {
    throw new Error(`Storage upload failed: ${storageErr.message}`);
  }

  const { error: docErr } = await supabaseAdmin.from('documents').insert({
    id: documentId,
    case_id: params.caseId,
    title: params.title,
    doc_type: params.docType,
    sensitivity_level: params.sensitivityLevel,
    mime_type: params.mimeType || 'application/pdf',
    uploaded_by: params.userId,
    status: 'ACTIVE',
    current_version_id: versionId,
  });

  if (docErr) {
    throw new Error(`Document insert failed: ${docErr.message}`);
  }

  const { error: verErr } = await supabaseAdmin.from('document_versions').insert({
    id: versionId,
    document_id: documentId,
    version_number: 1,
    storage_path: storagePath,
    file_hash: fileHash,
    file_size_bytes: params.buffer.length,
    created_by: params.userId,
  });

  if (verErr) {
    throw new Error(`Document version insert failed: ${verErr.message}`);
  }

  await supabaseAdmin.from('blockchain_events').insert({
    document_id: documentId,
    version_id: versionId,
    event_type: 'UPLOAD',
    hash: fileHash,
    actor_id: params.userId,
  });

  return { documentId, versionId, fileHash, storagePath };
}

/**
 * GET /api/v1/firs
 * Lists FIR records with search and filter support.
 * Protects complainant PII for roles without PII clearance.
 */
firsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const { userId, userRole, userCaseIds } = await resolveUser(req.headers.authorization);
    const isPrivileged = userRole === 'ADMIN' || userRole === 'SUPERVISOR';

    const search = String(req.query.search || '').trim();
    const policeStation = String(req.query.police_station || '').trim();
    const category = String(req.query.category || '').trim();
    const status = String(req.query.status || '').trim();
    const isDemoParam = req.query.is_demo;

    let query = supabaseAdmin
      .from('fir_records')
      .select('*')
      .order('created_at', { ascending: false });

    if (category && category !== 'ALL') {
      query = query.eq('incident_category', category);
    }
    if (status && status !== 'ALL') {
      query = query.eq('status', status);
    }
    if (isDemoParam === 'true') {
      query = query.eq('is_demo', true);
    } else if (isDemoParam === 'false') {
      query = query.eq('is_demo', false);
    }
    if (policeStation) {
      query = query.ilike('police_station', `%${policeStation}%`);
    }
    if (search) {
      query = query.or(
        `fir_number.ilike.%${search}%,police_station.ilike.%${search}%,incident_location.ilike.%${search}%,complainant_name.ilike.%${search}%`
      );
    }

    const { data: rows, error } = await query;
    if (error) {
      return res.status(500).json({ success: false, error: error.message });
    }

    // Scope non-privileged users to demo FIRs or assigned case FIRs
    const scoped = (rows || []).filter(
      (r: any) =>
        isPrivileged ||
        r.is_demo === true ||
        r.created_by === userId ||
        r.assigned_investigator_id === userId ||
        (r.case_id && userCaseIds.includes(r.case_id))
    );

    // Fetch document counts per case
    const caseIds = Array.from(new Set(scoped.map((r: any) => r.case_id).filter(Boolean)));
    const docCounts = new Map<string, number>();
    if (caseIds.length > 0) {
      const { data: docs } = await supabaseAdmin
        .from('documents')
        .select('id, case_id')
        .in('case_id', caseIds);
      for (const d of docs || []) {
        docCounts.set(d.case_id, (docCounts.get(d.case_id) || 0) + 1);
      }
    }

    const formatted = scoped.map((r: any) => ({
      ...r,
      complainant_contact: maskContact(r.complainant_contact, userRole),
      document_count: r.case_id ? docCounts.get(r.case_id) || 0 : 0,
    }));

    return res.status(200).json({
      success: true,
      firs: formatted,
      count: formatted.length,
    });
  } catch (err: any) {
    if (handleAuthError(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Failed to fetch FIR records.' });
  }
});

/**
 * GET /api/v1/firs/:id
 * Returns full FIR details, associated documents, and investigation audit history.
 */
firsRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const { userId, userRole, userCaseIds } = await resolveUser(req.headers.authorization);
    const isPrivileged = userRole === 'ADMIN' || userRole === 'SUPERVISOR';
    const { id } = req.params;

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const { data: fir, error } = await supabaseAdmin
      .from('fir_records')
      .select('*')
      .eq(isUuid ? 'id' : 'fir_number', id)
      .maybeSingle();

    if (error) {
      return res.status(500).json({ success: false, error: error.message });
    }
    if (!fir) {
      return res.status(404).json({ success: false, error: 'FIR record not found.' });
    }

    const canAccess =
      isPrivileged ||
      fir.is_demo === true ||
      fir.created_by === userId ||
      fir.assigned_investigator_id === userId ||
      (fir.case_id && userCaseIds.includes(fir.case_id));

    if (!canAccess) {
      return res.status(403).json({ success: false, error: 'Access denied to this FIR record.' });
    }

    // Load linked documents
    let documents: any[] = [];
    if (fir.case_id) {
      const { data: docs } = await supabaseAdmin
        .from('documents')
        .select(`
          id, title, doc_type, sensitivity_level, mime_type, status, created_at, current_version_id,
          document_versions!fk_current_version (id, version_number, file_hash, file_size_bytes, storage_path)
        `)
        .eq('case_id', fir.case_id)
        .order('created_at', { ascending: false });

      documents = (docs || []).map((d: any) => {
        const ver = Array.isArray(d.document_versions) ? d.document_versions[0] : d.document_versions;
        return {
          id: d.id,
          title: d.title,
          doc_type: d.doc_type,
          sensitivity_level: d.sensitivity_level,
          mime_type: d.mime_type,
          status: d.status,
          created_at: d.created_at,
          file_hash: ver?.file_hash || '',
          file_size_bytes: ver?.file_size_bytes || 0,
          version_number: ver?.version_number || 1,
        };
      });
    }

    // Load investigation history from audit_logs
    let history: any[] = [];
    const { data: logs } = await supabaseAdmin
      .from('audit_logs')
      .select('id, user_id, action, resource_type, resource_id, metadata, created_at')
      .or(fir.case_id ? `resource_id.eq.${fir.id},case_id.eq.${fir.case_id}` : `resource_id.eq.${fir.id}`)
      .order('created_at', { ascending: false })
      .limit(30);

    history = logs || [];

    return res.status(200).json({
      success: true,
      fir: {
        ...fir,
        complainant_contact: maskContact(fir.complainant_contact, userRole),
      },
      documents,
      history,
    });
  } catch (err: any) {
    if (handleAuthError(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Failed to load FIR details.' });
  }
});

/**
 * POST /api/v1/firs
 * Manual FIR Registration with PDF upload, SHA-256 hashing, Case linking, and Audit logging.
 */
firsRouter.post(
  '/',
  upload.fields([
    { name: 'fir_document', maxCount: 1 },
    { name: 'supporting_evidence', maxCount: 5 },
  ]),
  async (req: Request, res: Response) => {
    try {
      const { userId, userRole, profile } = await resolveUser(req.headers.authorization);
      if (!FIR_CREATOR_ROLES.includes(userRole)) {
        return res.status(403).json({
          success: false,
          error: `Forbidden: Role ${userRole} is not authorized to register an FIR.`,
        });
      }

      const {
        fir_number,
        police_station,
        complainant_name,
        complainant_contact,
        incident_category,
        incident_date,
        reporting_date,
        incident_location,
        incident_description,
        legal_sections,
        assigned_investigator_id,
        assigned_investigator_name,
      } = req.body;

      // Required field validation
      const missing: string[] = [];
      if (!fir_number?.trim()) missing.push('fir_number');
      if (!police_station?.trim()) missing.push('police_station');
      if (!complainant_name?.trim()) missing.push('complainant_name');
      if (!complainant_contact?.trim()) missing.push('complainant_contact');
      if (!incident_category?.trim()) missing.push('incident_category');
      if (!incident_date?.trim()) missing.push('incident_date');
      if (!reporting_date?.trim()) missing.push('reporting_date');
      if (!incident_location?.trim()) missing.push('incident_location');
      if (!incident_description?.trim()) missing.push('incident_description');

      if (missing.length > 0) {
        return res.status(400).json({
          success: false,
          error: `Missing required fields: ${missing.join(', ')}`,
        });
      }

      if (!ALLOWED_CATEGORIES.includes(incident_category)) {
        return res.status(400).json({
          success: false,
          error: `Invalid incident_category. Allowed: ${ALLOWED_CATEGORIES.join(', ')}`,
        });
      }

      // Date validation
      const incDate = new Date(incident_date);
      const repDate = new Date(reporting_date);
      if (Number.isNaN(incDate.getTime()) || Number.isNaN(repDate.getTime())) {
        return res.status(400).json({
          success: false,
          error: 'Invalid incident_date or reporting_date format (expected YYYY-MM-DD).',
        });
      }
      if (repDate < incDate) {
        return res.status(400).json({
          success: false,
          error: 'Reporting date cannot be earlier than incident date.',
        });
      }

      // File validation
      const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      const firFile = files?.fir_document?.[0];
      if (!firFile) {
        return res.status(400).json({
          success: false,
          error: 'FIR document PDF upload (fir_document) is required.',
        });
      }
      if (
        firFile.mimetype !== 'application/pdf' &&
        !firFile.originalname.toLowerCase().endsWith('.pdf')
      ) {
        return res.status(400).json({
          success: false,
          error: 'FIR document must be a valid PDF file.',
        });
      }

      const normalizedFirNumber = fir_number.trim();

      // Duplicate FIR check
      const { data: existingFir } = await supabaseAdmin
        .from('fir_records')
        .select('id')
        .eq('fir_number', normalizedFirNumber)
        .maybeSingle();

      if (existingFir) {
        return res.status(409).json({
          success: false,
          error: `Duplicate FIR number: "${normalizedFirNumber}" is already registered.`,
        });
      }

      // Create or reuse linked SDIIL case
      let caseId: string;
      const { data: existingCase } = await supabaseAdmin
        .from('cases')
        .select('id')
        .eq('case_number', normalizedFirNumber)
        .maybeSingle();

      if (existingCase) {
        caseId = existingCase.id;
      } else {
        const { data: createdCase, error: caseErr } = await supabaseAdmin
          .from('cases')
          .insert({
            case_number: normalizedFirNumber,
            title: `${incident_category} — ${incident_location.trim()} (${normalizedFirNumber})`,
            status: 'open',
            created_by: userId,
          })
          .select('id')
          .single();

        if (caseErr || !createdCase) {
          return res.status(500).json({
            success: false,
            error: `Failed to create linked case: ${caseErr?.message}`,
          });
        }
        caseId = createdCase.id;
      }

      // Assign creator & assigned investigator to case
      const assignees = new Set<string>([userId]);
      if (assigned_investigator_id && /^[0-9a-f-]{36}$/i.test(assigned_investigator_id)) {
        assignees.add(assigned_investigator_id);
      }
      for (const uid of assignees) {
        await supabaseAdmin
          .from('case_assignments')
          .upsert(
            { case_id: caseId, user_id: uid, role_in_case: uid === userId ? userRole.toLowerCase() : 'investigator' },
            { onConflict: 'case_id,user_id' }
          );
      }

      // Store FIR PDF in private Supabase Storage with SHA-256 hash
      const storedFirDoc = await storeFirDocument({
        caseId,
        userId,
        title: `FIR ${normalizedFirNumber} — Official Copy`,
        docType: 'FIR',
        sensitivityLevel: 'B',
        fileName: firFile.originalname,
        mimeType: firFile.mimetype,
        buffer: firFile.buffer,
      });

      // Store optional supporting evidence files
      const evidenceFiles = files?.supporting_evidence || [];
      const storedEvidence: any[] = [];
      for (const evFile of evidenceFiles) {
        const evDoc = await storeFirDocument({
          caseId,
          userId,
          title: `Evidence: ${evFile.originalname}`,
          docType: 'INVESTIGATION_REPORT',
          sensitivityLevel: 'B',
          fileName: evFile.originalname,
          mimeType: evFile.mimetype,
          buffer: evFile.buffer,
        });
        storedEvidence.push(evDoc);
      }

      // Resolve investigator name
      let investigatorName = assigned_investigator_name?.trim() || profile?.name || 'Assigned Investigating Officer';
      let investigatorId: string | null = null;
      if (assigned_investigator_id && /^[0-9a-f-]{36}$/i.test(assigned_investigator_id)) {
        investigatorId = assigned_investigator_id;
        const { data: invProfile } = await supabaseAdmin
          .from('profiles')
          .select('name')
          .eq('id', assigned_investigator_id)
          .maybeSingle();
        if (invProfile?.name) investigatorName = invProfile.name;
      } else {
        investigatorId = userId;
      }

      // Insert fir_records row (always is_demo: false for manual registrations)
      const { data: firRecord, error: firErr } = await supabaseAdmin
        .from('fir_records')
        .insert({
          fir_number: normalizedFirNumber,
          case_id: caseId,
          police_station: police_station.trim(),
          incident_date,
          reporting_date,
          incident_category,
          incident_location: incident_location.trim(),
          complainant_name: complainant_name.trim(),
          complainant_contact: complainant_contact.trim(),
          incident_description: incident_description.trim(),
          legal_sections: legal_sections?.trim() || null,
          assigned_investigator_id: investigatorId,
          assigned_investigator_name: investigatorName,
          status: 'REGISTERED',
          fir_document_id: storedFirDoc.documentId,
          is_demo: false,
          created_by: userId,
        })
        .select()
        .single();

      if (firErr || !firRecord) {
        return res.status(500).json({
          success: false,
          error: `Failed to save FIR record: ${firErr?.message}`,
        });
      }

      await logFirAudit(userId, 'FIR_REGISTERED', firRecord.id, caseId, req.ip || '127.0.0.1', {
        fir_number: normalizedFirNumber,
        police_station: police_station.trim(),
        incident_category,
        fir_document_id: storedFirDoc.documentId,
        fir_sha256: storedFirDoc.fileHash,
        supporting_evidence_count: storedEvidence.length,
      });

      return res.status(201).json({
        success: true,
        fir: firRecord,
        fir_document: storedFirDoc,
        supporting_evidence: storedEvidence,
      });
    } catch (err: any) {
      if (handleAuthError(res, err)) return;
      return res.status(500).json({ success: false, error: err?.message || 'FIR registration failed.' });
    }
  }
);

/**
 * POST /api/v1/firs/:id/review
 * Allows authorized investigators/supervisors/admins to review an FIR and update investigation status.
 */
firsRouter.post('/:id/review', async (req: Request, res: Response) => {
  try {
    const { userId, userRole, userCaseIds } = await resolveUser(req.headers.authorization);
    if (!FIR_REVIEWER_ROLES.includes(userRole)) {
      return res.status(403).json({
        success: false,
        error: `Forbidden: Role ${userRole} cannot review or update FIR investigation status.`,
      });
    }

    const { id } = req.params;
    const { status, review_note } = req.body;

    if (status && !ALLOWED_STATUSES.includes(status)) {
      return res.status(400).json({
        success: false,
        error: `Invalid status. Allowed: ${ALLOWED_STATUSES.join(', ')}`,
      });
    }

    const { data: fir } = await supabaseAdmin
      .from('fir_records')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (!fir) {
      return res.status(404).json({ success: false, error: 'FIR record not found.' });
    }

    const isPrivileged = userRole === 'ADMIN' || userRole === 'SUPERVISOR';
    if (!isPrivileged && !fir.is_demo && fir.assigned_investigator_id !== userId && (!fir.case_id || !userCaseIds.includes(fir.case_id))) {
      return res.status(403).json({ success: false, error: 'Access denied to review this FIR.' });
    }

    const nextStatus = status || fir.status;
    const { data: updated, error: updateErr } = await supabaseAdmin
      .from('fir_records')
      .update({
        status: nextStatus,
        reviewed_by: userId,
        reviewed_at: new Date().toISOString(),
        review_note: review_note?.trim() || fir.review_note,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select()
      .single();

    if (updateErr || !updated) {
      return res.status(500).json({ success: false, error: updateErr?.message || 'Update failed.' });
    }

    if (fir.case_id && (nextStatus === 'CLOSED' || nextStatus === 'UNDER_INVESTIGATION')) {
      await supabaseAdmin
        .from('cases')
        .update({ status: nextStatus === 'CLOSED' ? 'closed' : 'open' })
        .eq('id', fir.case_id);
    }

    await logFirAudit(userId, 'FIR_REVIEWED', fir.id, fir.case_id, req.ip || '127.0.0.1', {
      fir_number: fir.fir_number,
      new_status: nextStatus,
      review_note: review_note?.trim() || '',
    });

    return res.status(200).json({ success: true, fir: updated });
  } catch (err: any) {
    if (handleAuthError(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'FIR review failed.' });
  }
});

/**
 * POST /api/v1/firs/seed-demo
 * Idempotently seeds 6 fictional [SYNTHETIC DEMO DATA] FIR records across all 6 categories.
 */
firsRouter.post('/seed-demo', async (req: Request, res: Response) => {
  try {
    const { userId, userRole } = await resolveUser(req.headers.authorization);
    if (!['ADMIN', 'SUPERVISOR', 'INVESTIGATOR'].includes(userRole)) {
      return res.status(403).json({ success: false, error: 'Not authorized to seed demo FIRs.' });
    }

    const demoSamples = [
      {
        fir_number: 'DEMO-FIR-2026-001',
        police_station: 'Deccan Gymkhana Police Station, Pune',
        incident_date: '2026-08-12',
        reporting_date: '2026-08-12',
        incident_category: 'Theft',
        incident_location: 'FC Road Commercial Complex, Pune',
        complainant_name: '[SYNTHETIC] Ramesh Kulkarni',
        complainant_contact: '+91-98000-11001',
        incident_description: '[SYNTHETIC DEMO DATA] Fictional report of stolen commercial server hardware from locked office premises.',
        legal_sections: 'BNS Sec 303(2), 305',
        assigned_investigator_name: 'Insp. Vikram Rathore',
        status: 'UNDER_INVESTIGATION',
      },
      {
        fir_number: 'DEMO-FIR-2026-002',
        police_station: 'Cyber Crime Police Station, BKC Mumbai',
        incident_date: '2026-08-18',
        reporting_date: '2026-08-19',
        incident_category: 'Cybercrime',
        incident_location: 'Bandra Kurla Complex, Mumbai',
        complainant_name: '[SYNTHETIC] Priya Nair',
        complainant_contact: '+91-98000-11002',
        incident_description: '[SYNTHETIC DEMO DATA] Fictional unauthorized credential phishing and API token exfiltration incident.',
        legal_sections: 'IT Act Sec 66C, 66D; BNS Sec 318',
        assigned_investigator_name: 'Insp. Ananya Deshmukh',
        status: 'REGISTERED',
      },
      {
        fir_number: 'DEMO-FIR-2026-003',
        police_station: 'Economic Offences Wing (EOW), Delhi',
        incident_date: '2026-07-25',
        reporting_date: '2026-07-27',
        incident_category: 'Financial Fraud',
        incident_location: 'Connaught Place, New Delhi',
        complainant_name: '[SYNTHETIC] Arvind Mehta',
        complainant_contact: '+91-98000-11003',
        incident_description: '[SYNTHETIC DEMO DATA] Fictional shell-company invoice layering and wire diversion scheme.',
        legal_sections: 'BNS Sec 316(5), 318(4), 61(2)',
        assigned_investigator_name: 'SP Sunita Sharma',
        status: 'CHARGESHEET_FILED',
      },
      {
        fir_number: 'DEMO-FIR-2026-004',
        police_station: 'Indiranagar Police Station, Bengaluru',
        incident_date: '2026-09-01',
        reporting_date: '2026-09-02',
        incident_category: 'Missing Person',
        incident_location: '100 Feet Road, Indiranagar',
        complainant_name: '[SYNTHETIC] Kavita Rao',
        complainant_contact: '+91-98000-11004',
        incident_description: '[SYNTHETIC DEMO DATA] Fictional missing person report filed with last-seen CCTV coordinates.',
        legal_sections: 'Missing Person Missing/Tracing Protocol',
        assigned_investigator_name: 'Insp. Karthik Gowda',
        status: 'UNDER_INVESTIGATION',
      },
      {
        fir_number: 'DEMO-FIR-2026-005',
        police_station: 'Hinjawadi Police Station, Pune',
        incident_date: '2026-06-15',
        reporting_date: '2026-06-18',
        incident_category: 'Property Dispute',
        incident_location: 'Phase 2 IT Park Road, Hinjawadi',
        complainant_name: '[SYNTHETIC] Suresh Patil',
        complainant_contact: '+91-98000-11005',
        incident_description: '[SYNTHETIC DEMO DATA] Fictional land boundary encroachment and disputed lease agreement.',
        legal_sections: 'BNS Sec 329(3), 336',
        assigned_investigator_name: 'Insp. Vikram Rathore',
        status: 'CLOSED',
      },
      {
        fir_number: 'DEMO-FIR-2026-006',
        police_station: 'Special Cell, New Delhi',
        incident_date: '2026-08-28',
        reporting_date: '2026-08-29',
        incident_category: 'Document Forgery',
        incident_location: 'Patiala House Registry Zone, Delhi',
        complainant_name: '[SYNTHETIC] Meenakshi Iyer',
        complainant_contact: '+91-98000-11006',
        incident_description: '[SYNTHETIC DEMO DATA] Fictional forged notarized affidavit and tampered digital stamp certificate.',
        legal_sections: 'BNS Sec 336(3), 338, 340(2)',
        assigned_investigator_name: 'Dr. Subhash Bose',
        status: 'UNDER_INVESTIGATION',
      },
    ];

    let createdCount = 0;
    for (const sample of demoSamples) {
      const { data: exists } = await supabaseAdmin
        .from('fir_records')
        .select('id')
        .eq('fir_number', sample.fir_number)
        .maybeSingle();
      if (exists) continue;

      let caseId: string;
      const { data: existingCase } = await supabaseAdmin
        .from('cases')
        .select('id')
        .eq('case_number', sample.fir_number)
        .maybeSingle();

      if (existingCase) {
        caseId = existingCase.id;
      } else {
        const { data: newCase } = await supabaseAdmin
          .from('cases')
          .insert({
            case_number: sample.fir_number,
            title: `[SYNTHETIC DEMO] ${sample.incident_category} — ${sample.fir_number}`,
            status: sample.status === 'CLOSED' ? 'closed' : 'open',
            created_by: userId,
          })
          .select('id')
          .single();
        caseId = newCase!.id;
      }

      const pdfBuffer = getPristinePdfBuffer(`${sample.fir_number}.pdf`);
      const storedDoc = await storeFirDocument({
        caseId,
        userId,
        title: `[SYNTHETIC DEMO] ${sample.fir_number} Official Copy`,
        docType: 'FIR',
        sensitivityLevel: 'B',
        fileName: `${sample.fir_number}.pdf`,
        mimeType: 'application/pdf',
        buffer: pdfBuffer,
      });

      await supabaseAdmin.from('fir_records').insert({
        ...sample,
        case_id: caseId,
        assigned_investigator_id: userId,
        fir_document_id: storedDoc.documentId,
        is_demo: true,
        created_by: userId,
      });
      createdCount += 1;
    }

    return res.status(200).json({
      success: true,
      message: `Seeded ${createdCount} synthetic demo FIR records.`,
      created_count: createdCount,
    });
  } catch (err: any) {
    if (handleAuthError(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Failed to seed demo FIRs.' });
  }
});
