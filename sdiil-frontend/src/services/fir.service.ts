import { supabase } from './supabase.client';

export type FirCategory =
  | 'Theft'
  | 'Cybercrime'
  | 'Financial Fraud'
  | 'Missing Person'
  | 'Property Dispute'
  | 'Document Forgery'
  | 'Other';

export type FirStatus =
  | 'REGISTERED'
  | 'UNDER_INVESTIGATION'
  | 'CHARGESHEET_FILED'
  | 'CLOSED';

export interface FirRecord {
  id: string;
  fir_number: string;
  case_id: string | null;
  police_station: string;
  incident_date: string;
  reporting_date: string;
  incident_category: FirCategory;
  incident_location: string;
  complainant_name: string;
  complainant_contact: string;
  incident_description: string;
  legal_sections?: string | null;
  assigned_investigator_id?: string | null;
  assigned_investigator_name?: string | null;
  status: FirStatus;
  fir_document_id?: string | null;
  is_demo: boolean;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  review_note?: string | null;
  created_at: string;
  document_count?: number;
}

export interface FirAttachment {
  id: string;
  title: string;
  doc_type: string;
  sensitivity_level: string;
  mime_type?: string;
  status: string;
  created_at: string;
  file_hash: string;
  file_size_bytes: number;
  version_number: number;
}

export interface FirHistoryItem {
  id: string;
  user_id: string;
  action: string;
  resource_type: string;
  resource_id: string;
  metadata?: Record<string, any>;
  created_at: string;
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error('Session expired or not authenticated. Please log in again.');
  }
  return {
    Authorization: `Bearer ${session.access_token}`,
  };
}

function getApiBase(): string {
  return import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api/v1';
}

export const firService = {
  async listFirs(filters?: {
    search?: string;
    police_station?: string;
    category?: string;
    status?: string;
    is_demo?: 'ALL' | 'true' | 'false';
  }): Promise<FirRecord[]> {
    const headers = await getAuthHeaders();
    const params = new URLSearchParams();
    if (filters?.search?.trim()) params.set('search', filters.search.trim());
    if (filters?.police_station?.trim()) params.set('police_station', filters.police_station.trim());
    if (filters?.category && filters.category !== 'ALL') params.set('category', filters.category);
    if (filters?.status && filters.status !== 'ALL') params.set('status', filters.status);
    if (filters?.is_demo && filters.is_demo !== 'ALL') params.set('is_demo', filters.is_demo);

    const res = await fetch(`${getApiBase()}/firs?${params.toString()}`, { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Failed to load FIRs (HTTP ${res.status})`);
    }
    return data.firs || [];
  },

  async getFirDetail(id: string): Promise<{
    fir: FirRecord;
    documents: FirAttachment[];
    history: FirHistoryItem[];
  }> {
    const headers = await getAuthHeaders();
    const res = await fetch(`${getApiBase()}/firs/${encodeURIComponent(id)}`, { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Failed to load FIR details (HTTP ${res.status})`);
    }
    return {
      fir: data.fir,
      documents: data.documents || [],
      history: data.history || [],
    };
  },

  async registerFir(formData: FormData): Promise<{ fir: FirRecord; fir_document: any }> {
    const headers = await getAuthHeaders();
    const res = await fetch(`${getApiBase()}/firs`, {
      method: 'POST',
      headers,
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `FIR registration failed (HTTP ${res.status})`);
    }
    return data;
  },

  async reviewFir(id: string, payload: { status: FirStatus; review_note?: string }): Promise<FirRecord> {
    const headers = await getAuthHeaders();
    const res = await fetch(`${getApiBase()}/firs/${encodeURIComponent(id)}/review`, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Failed to submit FIR review (HTTP ${res.status})`);
    }
    return data.fir;
  },

  async seedDemoFirs(): Promise<{ created_count: number; message: string }> {
    const headers = await getAuthHeaders();
    const res = await fetch(`${getApiBase()}/firs/seed-demo`, {
      method: 'POST',
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Failed to seed demo FIRs (HTTP ${res.status})`);
    }
    return data;
  },
};
