import api, { API_ORIGIN } from './api';
import { uploadFileDirect, DirectUploadError, STALL_MS } from './directUpload';

// Files above this size go straight to Storage (uploadNoteDirect); smaller ones use POST /notes.
export const DIRECT_UPLOAD_MIN_BYTES = 5 * 1024 * 1024;
export const MAX_NOTE_PDF_BYTES = 50 * 1024 * 1024;

export const directUploadErrorMessage = (error: any): string => {
  if (error instanceof DirectUploadError) {
    if (error.kind === 'cancelled') return 'Upload cancelled.';
    if (error.kind === 'stalled') {
      return `The upload stopped: no data was sent for ${STALL_MS / 1000} seconds, even after retrying. Check your internet connection and try again.`;
    }
    if (error.kind === 'network') return 'Network error while sending the file to storage. Check your internet connection and try again.';
    return `${error.message}. Please try again.`;
  }
  return uploadErrorMessage(error);
};

// Admin note upload bounds (see createNote).
export const UPLOAD_STALL_MS = 90 * 1000;
// The server bounds storage at 5 minutes and database waits at about 1 minute.
export const UPLOAD_SERVER_WAIT_MS = 7 * 60 * 1000;
// 50 MB at 0.5 Mbit/s takes about 14 minutes.
export const UPLOAD_HARD_LIMIT_MS = 20 * 60 * 1000;

export type UploadAbortReason = 'stalled' | 'server' | 'cancelled';
export interface UploadProgress {
  loaded: number;
  total: number;
  sent: boolean;
}
export interface CreateNoteOptions {
  onProgress?: (progress: UploadProgress) => void;
  // Cancels the upload (the admin pressed Cancel).
  signal?: AbortSignal;
}

// The message the admin sees for a failed upload.
export const uploadErrorMessage = (error: any, reason: UploadAbortReason | null = null): string => {
  if (reason === 'cancelled' || error?.code === 'ERR_CANCELED') return 'Upload cancelled.';
  if (reason === 'stalled') {
    return `The upload stopped: no data was sent for ${UPLOAD_STALL_MS / 1000} seconds. Check your internet connection and try again.`;
  }
  if (reason === 'server') {
    return `The file was sent, but the server did not confirm within ${UPLOAD_SERVER_WAIT_MS / 60000} minutes. Check the Notes list before uploading again.`;
  }
  const status = error?.response?.status;
  if (status) return error.response.data?.message || `Upload failed: the server answered with HTTP ${status}.`;
  if (error?.code === 'ECONNABORTED') {
    return `The upload took longer than ${UPLOAD_HARD_LIMIT_MS / 60000} minutes and was stopped. Try a smaller file or a faster connection.`;
  }
  return 'Upload failed: the server could not be reached. Check your internet connection and try again.';
};

export interface Note {
  _id: string;
  title: string;
  description: string;
  college: string;
  course: string;
  semester: string;
  subject: string;
  price: number;
  pdfPath: string;
  status: 'active' | 'inactive';
  uploadedBy: {
    _id: string;
    email: string;
    role: string;
  };
  views: number;
  purchases: number;
  hasAccess?: boolean;
  createdAt: string;
}

export interface Bundle {
  _id: string;
  title: string;
  description: string;
  price: number;
  noteIds: Note[];
  college: string;
  course: string;
  semester: string;
  status: 'active' | 'inactive';
  createdBy: {
    _id: string;
    email: string;
    role: string;
  };
  purchases: number;
  hasAccess?: boolean;
  createdAt: string;
}

export interface NoteFilters {
  college?: string;
  course?: string;
  semester?: string;
  subject?: string;
  search?: string;
  sort?: 'price-low' | 'price-high' | 'newest';
  free?: boolean;
}

class NotesService {
  async getNotes(filters?: NoteFilters, page?: number, limit?: number): Promise<Note[]> {
    try {
      const params = { ...filters, ...(page !== undefined ? { page } : {}), ...(limit !== undefined ? { limit } : {}) };
      const response = await api.get('/notes', { params });
      return response.data.notes || [];
    } catch (error) {
      console.error('Get notes error:', error);
      return [];
    }
  }

  async getNote(id: string): Promise<Note | null> {
    try {
      const response = await api.get(`/notes/${id}`);
      return response.data.note;
    } catch (error) {
      console.error('Get note error:', error);
      return null;
    }
  }


  // Progress is reported while the file is sent. Instead of one fixed timeout for the whole request,
  // the upload is cancelled when no bytes go out for UPLOAD_STALL_MS, or when the server has not
  // answered UPLOAD_SERVER_WAIT_MS after the last byte; the error then carries a readable message.
  async createNote(formData: FormData, options: CreateNoteOptions = {}): Promise<Note | null> {
    const controller = new AbortController();
    let reason: UploadAbortReason | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (next: UploadAbortReason, ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        reason = next;
        controller.abort();
      }, ms);
    };
    arm('stalled', UPLOAD_STALL_MS);
    const onCancel = () => {
      reason = 'cancelled';
      controller.abort();
    };
    if (options.signal?.aborted) onCancel();
    options.signal?.addEventListener('abort', onCancel);
    try {
      const response = await api.post('/notes', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: UPLOAD_HARD_LIMIT_MS,
        signal: controller.signal,
        onUploadProgress: (event) => {
          const total = event.total || 0;
          const sent = total > 0 && event.loaded >= total;
          arm(sent ? 'server' : 'stalled', sent ? UPLOAD_SERVER_WAIT_MS : UPLOAD_STALL_MS);
          options.onProgress?.({ loaded: event.loaded, total, sent });
        }
      });
      return response.data.note;
    } catch (error: any) {
      console.error('Create note error:', error);
      if (error && typeof error === 'object') error.userMessage = uploadErrorMessage(error, reason);
      throw error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onCancel);
    }
  }

  // Direct path for large files (services/directUpload.ts): signed upload URL from the API, the PDF
  // straight to Storage with progress, then finalize, where the server checks the file and creates the note.
  async uploadNoteDirect(fields: Record<string, string>, file: File, options: CreateNoteOptions = {}): Promise<Note | null> {
    const signal = options.signal || new AbortController().signal;
    try {
      const { data } = await api.post('/notes/upload-url', { size: file.size }, { signal });
      const target = data.upload;
      await uploadFileDirect(file, target, {
        signal,
        onProgress: (loaded, total) => options.onProgress?.({ loaded, total, sent: loaded >= total })
      });
      const response = await api.post('/notes/finalize', { ...fields, key: target.key, ticket: target.ticket }, { signal });
      return response.data.note;
    } catch (error: any) {
      console.error('Direct note upload error:', error);
      if (error && typeof error === 'object') error.userMessage = directUploadErrorMessage(error);
      throw error;
    }
  }

  async uploadNote(formData: FormData, options: CreateNoteOptions = {}): Promise<Note | null> {
    return this.createNote(formData, options);
  }

  async updateNote(id: string, data: Partial<Note>): Promise<Note | null> {
    try {
      const response = await api.put(`/notes/${id}`, data);
      return response.data.note;
    } catch (error) {
      console.error('Update note error:', error);
      return null;
    }
  }

  async deleteNote(id: string): Promise<boolean> {
    try {
      await api.delete(`/notes/${id}`);
      return true;
    } catch (error) {
      console.error('Delete note error:', error);
      return false;
    }
  }

  async checkAccess(id: string): Promise<boolean> {
    try {
      const response = await api.get(`/notes/${id}/access`);
      return response.data.hasAccess;
    } catch {
      return false;
    }
  }

  async getBundles(filters?: NoteFilters): Promise<Bundle[]> {
    try {
      const response = await api.get('/bundles', { params: filters });
      return response.data.bundles || [];
    } catch (error) {
      console.error('Get bundles error:', error);
      return [];
    }
  }

  async getBundle(id: string): Promise<Bundle | null> {
    try {
      const response = await api.get(`/bundles/${id}`);
      return response.data.bundle;
    } catch (error) {
      console.error('Get bundle error:', error);
      return null;
    }
  }

  async getBundleById(id: string): Promise<Bundle | null> {
    return this.getBundle(id);
  }

  async createBundle(data: Partial<Bundle>): Promise<Bundle | null> {
    try {
      const response = await api.post('/bundles', data);
      return response.data.bundle;
    } catch (error) {
      console.error('Create bundle error:', error);
      throw error;
    }
  }

  async updateBundle(id: string, data: Partial<Bundle>): Promise<Bundle | null> {
    try {
      const response = await api.put(`/bundles/${id}`, data);
      return response.data.bundle;
    } catch (error) {
      console.error('Update bundle error:', error);
      return null;
    }
  }

  async deleteBundle(id: string): Promise<boolean> {
    try {
      await api.delete(`/bundles/${id}`);
      return true;
    } catch (error) {
      console.error('Delete bundle error:', error);
      return false;
    }
  }

  // Asks the backend for a 60 s viewer token (login JWT in the header), then builds the stream URL.
  // A 401 here means the session expired; the api interceptor handles the redirect.
  async getNotePDFUrl(id: string): Promise<string> {
    const response = await api.post(`/viewer/${id}/token`);
    const token = response.data.token;
    return `${API_ORIGIN}/api/viewer/note/${id}?token=${encodeURIComponent(token)}`;
  }

  async getAccessibleNotes(): Promise<Note[]> {
    try {
      const response = await api.get('/viewer/accessible-notes');
      return response.data.notes || [];
    } catch (error) {
      console.error('Get accessible notes error:', error);
      return [];
    }
  }

  async getRecentlyViewed(): Promise<Note[]> {
    try {
      const response = await api.get('/viewer/recently-viewed');
      return response.data.notes || [];
    } catch (error) {
      console.error('Get recently viewed error:', error);
      return [];
    }
  }

  async searchNotes(query: string): Promise<Note[]> {
    return this.getNotes({ search: query });
  }

  async filterNotes(filters: NoteFilters): Promise<Note[]> {
    return this.getNotes(filters);
  }
}

const notesService = new NotesService();
export default notesService;

// ALL EXPORTS - Every possible variation
export const getNotes = (filters?: NoteFilters, page?: number, limit?: number) => notesService.getNotes(filters, page, limit);
export const getNote = (id: string) => notesService.getNote(id);
export const createNote = (formData: FormData, options?: CreateNoteOptions) => notesService.createNote(formData, options);
export const uploadNote = (formData: FormData, options?: CreateNoteOptions) => notesService.uploadNote(formData, options);
export const uploadNoteDirect = (fields: Record<string, string>, file: File, options?: CreateNoteOptions) =>
  notesService.uploadNoteDirect(fields, file, options);
export const updateNote = (id: string, data: Partial<Note>) => notesService.updateNote(id, data);
export const deleteNote = (id: string) => notesService.deleteNote(id);
export const checkAccess = (id: string) => notesService.checkAccess(id);
export const getBundles = (filters?: NoteFilters) => notesService.getBundles(filters);
export const getBundle = (id: string) => notesService.getBundle(id);
export const getBundleById = (id: string) => notesService.getBundleById(id);
export const createBundle = (data: Partial<Bundle>) => notesService.createBundle(data);
export const updateBundle = (id: string, data: Partial<Bundle>) => notesService.updateBundle(id, data);
export const deleteBundle = (id: string) => notesService.deleteBundle(id);
export const getAccessibleNotes = () => notesService.getAccessibleNotes();
export const getRecentlyViewed = () => notesService.getRecentlyViewed();
export const getNotePDFUrl = (id: string) => notesService.getNotePDFUrl(id);
export const searchNotes = (query: string) => notesService.searchNotes(query);
export const filterNotes = (filters: NoteFilters) => notesService.filterNotes(filters);