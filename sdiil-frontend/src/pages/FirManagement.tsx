import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  FileText,
  Plus,
  Search,
  ShieldAlert,
  ArrowLeft,
  Calendar,
  MapPin,
  UserCheck,
  Building2,
  Hash,
  UploadCloud,
  CheckCircle2,
  Clock,
  FolderLock,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  firService,
  FirRecord,
  FirAttachment,
  FirHistoryItem,
  FirCategory,
  FirStatus,
} from '@/services/fir.service';

export interface FirManagementProps {
  onSelectCase: (caseId: string) => void;
  onSelectDoc: (docId: string) => void;
}

const FIR_CATEGORIES: FirCategory[] = [
  'Theft',
  'Cybercrime',
  'Financial Fraud',
  'Missing Person',
  'Property Dispute',
  'Document Forgery',
  'Other',
];

const FIR_STATUSES: FirStatus[] = [
  'REGISTERED',
  'UNDER_INVESTIGATION',
  'CHARGESHEET_FILED',
  'CLOSED',
];

export const FirManagement: React.FC<FirManagementProps> = ({
  onSelectCase,
  onSelectDoc,
}) => {
  const { user } = useAuth();
  const [firs, setFirs] = useState<FirRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [stationFilter, setStationFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [demoFilter, setDemoFilter] = useState<'ALL' | 'true' | 'false'>('ALL');

  // Detail view
  const [selectedFir, setSelectedFir] = useState<FirRecord | null>(null);
  const [firDocs, setFirDocs] = useState<FirAttachment[]>([]);
  const [firHistory, setFirHistory] = useState<FirHistoryItem[]>([]);
  const [isDetailLoading, setIsDetailLoading] = useState(false);

  // Investigator Review form
  const [reviewStatus, setReviewStatus] = useState<FirStatus>('UNDER_INVESTIGATION');
  const [reviewNote, setReviewNote] = useState('');
  const [isReviewing, setIsReviewing] = useState(false);

  // Demo seed state
  const [isSeedingDemo, setIsSeedingDemo] = useState(false);

  // Manual Registration Modal
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formData, setFormData] = useState({
    fir_number: '',
    police_station: '',
    complainant_name: '',
    complainant_contact: '',
    incident_category: 'Cybercrime' as FirCategory,
    incident_date: '',
    reporting_date: '',
    incident_location: '',
    incident_description: '',
    legal_sections: '',
    assigned_investigator_name: '',
  });
  const [firPdf, setFirPdf] = useState<File | null>(null);
  const [evidenceFiles, setEvidenceFiles] = useState<File[]>([]);

  const canRegister = ['ADMIN', 'SUPERVISOR', 'INVESTIGATOR', 'COURT_REGISTRAR'].includes(
    user?.role || ''
  );
  const canReview = ['ADMIN', 'SUPERVISOR', 'INVESTIGATOR'].includes(user?.role || '');

  const loadFirs = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const list = await firService.listFirs({
        search: searchQuery,
        police_station: stationFilter,
        category: categoryFilter,
        status: statusFilter,
        is_demo: demoFilter,
      });
      setFirs(list);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load FIR records.');
    } finally {
      setIsLoading(false);
    }
  }, [searchQuery, stationFilter, categoryFilter, statusFilter, demoFilter]);

  useEffect(() => {
    loadFirs();
  }, [loadFirs]);

  const openFirDetails = async (fir: FirRecord) => {
    setIsDetailLoading(true);
    try {
      const detail = await firService.getFirDetail(fir.id);
      setSelectedFir(detail.fir);
      setFirDocs(detail.documents);
      setFirHistory(detail.history);
      setReviewStatus(detail.fir.status);
      setReviewNote(detail.fir.review_note || '');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load FIR details');
    } finally {
      setIsDetailLoading(false);
    }
  };

  const handleSeedDemo = async () => {
    setIsSeedingDemo(true);
    try {
      const res = await firService.seedDemoFirs();
      toast.success(res.message);
      await loadFirs();
    } catch (err: any) {
      toast.error(err?.message || 'Could not load demo FIRs');
    } finally {
      setIsSeedingDemo(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Client-side validation
    if (
      !formData.fir_number.trim() ||
      !formData.police_station.trim() ||
      !formData.complainant_name.trim() ||
      !formData.complainant_contact.trim() ||
      !formData.incident_date ||
      !formData.reporting_date ||
      !formData.incident_location.trim() ||
      !formData.incident_description.trim()
    ) {
      toast.error('Please fill in all required FIR fields.');
      return;
    }

    if (new Date(formData.reporting_date) < new Date(formData.incident_date)) {
      toast.error('Reporting date cannot be earlier than incident date.');
      return;
    }

    if (!firPdf) {
      toast.error('Please upload the official FIR document (PDF).');
      return;
    }
    if (firPdf.type !== 'application/pdf' && !firPdf.name.toLowerCase().endsWith('.pdf')) {
      toast.error('FIR document must be a PDF file.');
      return;
    }
    if (firPdf.size > 25 * 1024 * 1024) {
      toast.error('FIR PDF size must be 25 MB or less.');
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = new FormData();
      Object.entries(formData).forEach(([k, v]) => payload.append(k, v));
      payload.append('fir_document', firPdf);
      evidenceFiles.forEach((f) => payload.append('supporting_evidence', f));

      const result = await firService.registerFir(payload);
      toast.success(`FIR ${result.fir.fir_number} registered with SHA-256 integrity anchor.`);
      setShowRegisterModal(false);
      setFormData({
        fir_number: '',
        police_station: '',
        complainant_name: '',
        complainant_contact: '',
        incident_category: 'Cybercrime',
        incident_date: '',
        reporting_date: '',
        incident_location: '',
        incident_description: '',
        legal_sections: '',
        assigned_investigator_name: '',
      });
      setFirPdf(null);
      setEvidenceFiles([]);
      await loadFirs();
    } catch (err: any) {
      toast.error(err?.message || 'FIR registration failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFir) return;
    setIsReviewing(true);
    try {
      const updated = await firService.reviewFir(selectedFir.id, {
        status: reviewStatus,
        review_note: reviewNote,
      });
      setSelectedFir(updated);
      toast.success('FIR investigation review recorded in audit trail.');
      await openFirDetails(updated);
      await loadFirs();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update FIR review');
    } finally {
      setIsReviewing(false);
    }
  };

  const statusBadgeClass = (status: FirStatus) => {
    switch (status) {
      case 'REGISTERED':
        return 'bg-accent-primary/15 text-accent-primary border-accent-primary/30';
      case 'UNDER_INVESTIGATION':
        return 'bg-amber-500/15 text-amber-400 border-amber-500/30';
      case 'CHARGESHEET_FILED':
        return 'bg-purple-500/15 text-purple-400 border-purple-500/30';
      case 'CLOSED':
        return 'bg-accent-success/15 text-accent-success border-accent-success/30';
    }
  };

  // FIR Details View
  if (selectedFir) {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border">
          <div className="flex items-center gap-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setSelectedFir(null)}
              leftIcon={<ArrowLeft className="w-4 h-4" />}
            >
              Back to FIRs
            </Button>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-h2 font-bold text-text-primary font-mono">
                  {selectedFir.fir_number}
                </h1>
                {selectedFir.is_demo ? (
                  <span className="px-2 py-0.5 text-[10px] font-mono font-semibold rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">
                    SYNTHETIC DEMO DATA
                  </span>
                ) : (
                  <span className="px-2 py-0.5 text-[10px] font-mono font-semibold rounded bg-accent-primary/15 text-accent-primary border border-accent-primary/30">
                    USER-REGISTERED PROTOTYPE FIR
                  </span>
                )}
                <span
                  className={`px-2 py-0.5 text-[10px] font-mono font-semibold rounded border ${statusBadgeClass(
                    selectedFir.status
                  )}`}
                >
                  {selectedFir.status.replace(/_/g, ' ')}
                </span>
              </div>
              <p className="text-xs text-text-muted mt-0.5">{selectedFir.police_station}</p>
            </div>
          </div>

          {selectedFir.case_id && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => onSelectCase(selectedFir.case_id!)}
              leftIcon={<FolderLock className="w-4 h-4" />}
            >
              Open Linked SDIIL Case
            </Button>
          )}
        </div>

        {!selectedFir.is_demo && (
          <Alert variant="info" title="Prototype Registration Notice">
            This FIR record was registered in the SDIIL prototype vault with SHA-256 evidence anchoring. It does not represent an official live CCTNS police network filing.
          </Alert>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Core FIR Details */}
          <Card className="lg:col-span-2 p-6 space-y-5">
            <h3 className="text-h3 font-semibold text-text-primary border-b border-border pb-2">
              FIR Metadata & Incident Summary
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <span className="text-text-muted block">Incident Category</span>
                <span className="text-text-primary font-semibold">{selectedFir.incident_category}</span>
              </div>
              <div>
                <span className="text-text-muted block">Applicable Legal Sections</span>
                <span className="text-text-primary font-mono">{selectedFir.legal_sections || 'Not specified'}</span>
              </div>
              <div>
                <span className="text-text-muted block">Incident Date</span>
                <span className="text-text-primary">{selectedFir.incident_date}</span>
              </div>
              <div>
                <span className="text-text-muted block">Reporting Date</span>
                <span className="text-text-primary">{selectedFir.reporting_date}</span>
              </div>
              <div>
                <span className="text-text-muted block">Incident Location</span>
                <span className="text-text-primary">{selectedFir.incident_location}</span>
              </div>
              <div>
                <span className="text-text-muted block">Assigned Investigator</span>
                <span className="text-text-primary">{selectedFir.assigned_investigator_name || 'Unassigned'}</span>
              </div>
              <div>
                <span className="text-text-muted block">Complainant Name</span>
                <span className="text-text-primary">{selectedFir.complainant_name}</span>
              </div>
              <div>
                <span className="text-text-muted block">Complainant Contact (PII Protected)</span>
                <span className="text-text-primary font-mono">{selectedFir.complainant_contact}</span>
              </div>
            </div>

            <div>
              <span className="text-xs text-text-muted block mb-1">Incident Description</span>
              <p className="text-xs text-text-secondary bg-bg-elevated p-3 rounded-card border border-border leading-relaxed">
                {selectedFir.incident_description}
              </p>
            </div>

            {/* Associated Documents */}
            <div className="space-y-3 pt-2 border-t border-border">
              <h4 className="text-sm font-semibold text-text-primary">
                Document Attachments ({firDocs.length})
              </h4>
              {isDetailLoading ? (
                <p className="text-xs text-text-muted">Loading attachments...</p>
              ) : firDocs.length === 0 ? (
                <p className="text-xs text-text-muted">No documents attached.</p>
              ) : (
                <div className="space-y-2">
                  {firDocs.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-card bg-bg-elevated border border-border"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <FileText className="w-4 h-4 text-accent-primary" />
                          <span className="text-xs font-semibold text-text-primary">{doc.title}</span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-bg-primary border border-border text-text-muted">
                            {doc.doc_type} • v{doc.version_number}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-text-muted flex items-center gap-1">
                          <Hash className="w-3 h-3" />
                          SHA-256: {doc.file_hash || 'Pending'}
                        </div>
                      </div>
                      <Button variant="secondary" size="sm" onClick={() => onSelectDoc(doc.id)}>
                        Inspect & Verify
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>

          {/* Right Column: Investigator Review & Audit History */}
          <div className="space-y-6">
            {canReview && (
              <Card className="p-5 space-y-4">
                <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-accent-primary" />
                  Investigator Review & Status
                </h3>
                <form onSubmit={handleReviewSubmit} className="space-y-3">
                  <div>
                    <label className="block text-xs text-text-secondary mb-1">
                      Investigation Status
                    </label>
                    <select
                      value={reviewStatus}
                      onChange={(e) => setReviewStatus(e.target.value as FirStatus)}
                      className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                    >
                      {FIR_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st.replace(/_/g, ' ')}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-text-secondary mb-1">
                      Review Note
                    </label>
                    <textarea
                      rows={3}
                      value={reviewNote}
                      onChange={(e) => setReviewNote(e.target.value)}
                      placeholder="Enter investigation review findings..."
                      className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                    />
                  </div>
                  <Button type="submit" variant="primary" size="sm" isLoading={isReviewing} className="w-full">
                    Save Review & Update Status
                  </Button>
                </form>
              </Card>
            )}

            <Card className="p-5 space-y-3">
              <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
                <Clock className="w-4 h-4 text-accent-primary" />
                Investigation History ({firHistory.length})
              </h3>
              {firHistory.length === 0 ? (
                <p className="text-xs text-text-muted">No audit events recorded yet.</p>
              ) : (
                <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                  {firHistory.map((h) => (
                    <div key={h.id} className="text-xs p-2.5 rounded bg-bg-elevated border border-border/70">
                      <div className="font-mono font-semibold text-accent-primary">{h.action}</div>
                      <div className="text-[11px] text-text-muted mt-0.5">
                        {new Date(h.created_at).toLocaleString()}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border">
        <div>
          <h1 className="text-h1 font-bold text-text-primary">FIR Management</h1>
          <p className="text-xs text-text-secondary mt-1">
            Browse synthetic demo FIRs or register a new FIR with SHA-256 PDF evidence anchoring.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {canReview && (
            <Button
              variant="secondary"
              size="sm"
              isLoading={isSeedingDemo}
              onClick={handleSeedDemo}
              leftIcon={<Sparkles className="w-4 h-4 text-amber-400" />}
            >
              Load Demo FIRs
            </Button>
          )}
          {canRegister && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => setShowRegisterModal(true)}
              leftIcon={<Plus className="w-4 h-4" />}
            >
              Register New FIR
            </Button>
          )}
        </div>
      </div>

      {/* Filters Bar */}
      <Card className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-text-muted absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search FIR number..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
          />
        </div>
        <input
          type="text"
          value={stationFilter}
          onChange={(e) => setStationFilter(e.target.value)}
          placeholder="Filter by Police Station..."
          className="w-full px-3 py-1.5 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
        />
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="w-full px-3 py-1.5 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
        >
          <option value="ALL">All Categories</option>
          {FIR_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="w-full px-3 py-1.5 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
        >
          <option value="ALL">All Statuses</option>
          {FIR_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
        <select
          value={demoFilter}
          onChange={(e) => setDemoFilter(e.target.value as 'ALL' | 'true' | 'false')}
          className="w-full px-3 py-1.5 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
        >
          <option value="ALL">All Records (Demo + Registered)</option>
          <option value="true">Synthetic Demo FIRs Only</option>
          <option value="false">User-Registered FIRs Only</option>
        </select>
      </Card>

      {errorMsg && (
        <Alert variant="danger" title="Failed to load FIR records">
          {errorMsg}
        </Alert>
      )}

      {/* FIR Cards Grid */}
      {isLoading ? (
        <div className="py-12 text-center text-xs text-text-muted">Loading FIR records...</div>
      ) : firs.length === 0 ? (
        <Card className="p-10 text-center space-y-3">
          <ShieldAlert className="w-8 h-8 text-text-muted mx-auto" />
          <p className="text-sm font-semibold text-text-primary">No FIR Records Found</p>
          <p className="text-xs text-text-muted max-w-md mx-auto">
            Load the 6 synthetic demo FIR categories or register a new FIR manually.
          </p>
          <div className="flex justify-center gap-2">
            {canReview && (
              <Button variant="secondary" size="sm" onClick={handleSeedDemo} isLoading={isSeedingDemo}>
                Load Demo FIRs
              </Button>
            )}
            {canRegister && (
              <Button variant="primary" size="sm" onClick={() => setShowRegisterModal(true)}>
                + Register New FIR
              </Button>
            )}
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {firs.map((fir) => (
            <Card
              key={fir.id}
              onClick={() => openFirDetails(fir)}
              className="p-5 space-y-3 cursor-pointer hover:border-accent-primary transition-all"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="font-mono text-xs font-bold text-accent-primary">
                  {fir.fir_number}
                </span>
                <div className="flex items-center gap-1.5 flex-wrap justify-end">
                  {fir.is_demo && (
                    <span className="px-1.5 py-0.5 text-[9px] font-mono font-semibold rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">
                      SYNTHETIC DEMO
                    </span>
                  )}
                  <span
                    className={`px-1.5 py-0.5 text-[9px] font-mono font-semibold rounded border ${statusBadgeClass(
                      fir.status
                    )}`}
                  >
                    {fir.status.replace(/_/g, ' ')}
                  </span>
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-text-primary">{fir.incident_category}</div>
                <p className="text-xs text-text-secondary line-clamp-2 mt-1">
                  {fir.incident_description}
                </p>
              </div>

              <div className="space-y-1 text-[11px] text-text-muted pt-2 border-t border-border">
                <div className="flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{fir.police_station}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{fir.incident_location}</span>
                </div>
                <div className="flex items-center justify-between pt-1">
                  <span className="flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5" />
                    {fir.incident_date}
                  </span>
                  <span className="flex items-center gap-1">
                    <UserCheck className="w-3.5 h-3.5" />
                    {fir.assigned_investigator_name || 'Unassigned'}
                  </span>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Manual FIR Registration Modal */}
      {showRegisterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 overflow-y-auto">
          <Card className="w-full max-w-2xl p-6 space-y-4 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div>
                <h3 className="text-h3 font-semibold text-text-primary">Manual FIR Registration</h3>
                <p className="text-[11px] text-text-muted">
                  Prototype registration — hashes FIR PDF with SHA-256 and links a new SDIIL Case.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowRegisterModal(false)}
                className="text-xs text-text-muted hover:text-text-primary"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleRegisterSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-text-secondary mb-1">1. FIR Number *</label>
                  <input
                    type="text"
                    required
                    value={formData.fir_number}
                    onChange={(e) => setFormData({ ...formData, fir_number: e.target.value })}
                    placeholder="FIR-2026-MH-0401"
                    className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">2. Police Station *</label>
                  <input
                    type="text"
                    required
                    value={formData.police_station}
                    onChange={(e) => setFormData({ ...formData, police_station: e.target.value })}
                    placeholder="Deccan Police Station, Pune"
                    className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">3. Complainant Name *</label>
                  <input
                    type="text"
                    required
                    value={formData.complainant_name}
                    onChange={(e) => setFormData({ ...formData, complainant_name: e.target.value })}
                    placeholder="Full name"
                    className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">4. Complainant Contact *</label>
                  <input
                    type="text"
                    required
                    value={formData.complainant_contact}
                    onChange={(e) => setFormData({ ...formData, complainant_contact: e.target.value })}
                    placeholder="+91-98XXXXXXXX"
                    className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">5. Incident Category *</label>
                  <select
                    value={formData.incident_category}
                    onChange={(e) =>
                      setFormData({ ...formData, incident_category: e.target.value as FirCategory })
                    }
                    className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                  >
                    {FIR_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">8. Incident Location *</label>
                  <input
                    type="text"
                    required
                    value={formData.incident_location}
                    onChange={(e) => setFormData({ ...formData, incident_location: e.target.value })}
                    placeholder="Street / Locality / City"
                    className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">6. Incident Date *</label>
                  <input
                    type="date"
                    required
                    value={formData.incident_date}
                    onChange={(e) => setFormData({ ...formData, incident_date: e.target.value })}
                    className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">7. Reporting Date *</label>
                  <input
                    type="date"
                    required
                    value={formData.reporting_date}
                    onChange={(e) => setFormData({ ...formData, reporting_date: e.target.value })}
                    className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">10. Applicable Legal Sections</label>
                  <input
                    type="text"
                    value={formData.legal_sections}
                    onChange={(e) => setFormData({ ...formData, legal_sections: e.target.value })}
                    placeholder="e.g., BNS Sec 318, IT Act 66D"
                    className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">11. Assigned Investigating Officer</label>
                  <input
                    type="text"
                    value={formData.assigned_investigator_name}
                    onChange={(e) =>
                      setFormData({ ...formData, assigned_investigator_name: e.target.value })
                    }
                    placeholder={user?.full_name || 'Officer name'}
                    className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-text-secondary mb-1">9. Incident Description *</label>
                <textarea
                  rows={3}
                  required
                  value={formData.incident_description}
                  onChange={(e) => setFormData({ ...formData, incident_description: e.target.value })}
                  placeholder="Detailed summary of the reported incident..."
                  className="w-full px-3 py-2 text-xs rounded-button bg-bg-elevated border border-border text-text-primary"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-text-secondary mb-1">
                    12. FIR Document Upload (PDF) *
                  </label>
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    required
                    onChange={(e) => setFirPdf(e.target.files?.[0] || null)}
                    className="w-full text-xs text-text-secondary file:mr-3 file:py-1.5 file:px-3 file:rounded-button file:border-0 file:bg-accent-primary/20 file:text-accent-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">
                    13. Supporting Evidence (Optional)
                  </label>
                  <input
                    type="file"
                    multiple
                    onChange={(e) => setEvidenceFiles(Array.from(e.target.files || []))}
                    className="w-full text-xs text-text-secondary file:mr-3 file:py-1.5 file:px-3 file:rounded-button file:border-0 file:bg-bg-elevated file:text-text-primary"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-border">
                <Button type="button" variant="ghost" size="sm" onClick={() => setShowRegisterModal(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isLoading={isSubmitting}
                  leftIcon={<UploadCloud className="w-4 h-4" />}
                >
                  Register FIR & Anchor Hash
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
};
