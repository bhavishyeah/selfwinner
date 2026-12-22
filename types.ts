// Shapes returned by the backend API (every record carries both `id` and `_id`).

export type UserRole = 'student' | 'admin';

export interface UserProfile {
  college: string;
  course: string;
  semester: string;
  hobbies: string[];
  language: string;
  gender: string;
  personality: string;
}

export interface User {
  id: string;
  _id?: string;
  email: string;
  name?: string;
  role: UserRole;
  isActive?: boolean;
  profile?: UserProfile | { hasProfile: boolean; college?: string; course?: string; semester?: string };
}

export interface Note {
  id: string;
  _id: string;
  title: string;
  description: string;
  college: string;
  course: string;
  semester: string;
  subject: string;
  price: number;
  status?: string;
  featured?: boolean;
  views?: number;
  purchases?: number;
  readers?: number;
  hasAccess?: boolean;
  createdAt?: string;
  // Only used by the old card components that are removed in task 5.14
  fileUrl?: string;
  isFree?: boolean;
  tags?: string[];
  previewUrl?: string;
}

export interface Bundle {
  id: string;
  _id: string;
  title: string;
  description: string;
  price: number;
  noteIds: Pick<Note, 'id' | '_id' | 'title' | 'subject' | 'price'>[];
  status?: string;
  hasAccess?: boolean;
}

// Item a purchase points at (joined by the API). For a bundle, `notes` lists the notes inside it.
export interface PurchasedItem {
  id: string;
  _id: string;
  title: string;
  price: number;
  notes?: { id: string; _id: string; title: string; subject: string }[];
}

export interface Purchase {
  id: string;
  _id: string;
  userId: string;
  itemId: PurchasedItem | null;
  itemType: 'note' | 'bundle';
  amount: number;
  orderId: string;
  paymentId?: string;
  status: string;
  createdAt: string;
}

export interface FilterState {
  college: string;
  course: string;
  semester: string;
  subject: string;
  search?: string;
  sort?: string;
}
