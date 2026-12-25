export interface Task {
  id: string;
  title: string;
  notes: string | null;
  dueDate: string | null;
  reminderAt: string | null;
  isCompleted: boolean;
  isImportant: boolean;
  difficulty: 'easy' | 'medium' | 'hard' | null;
  categoryId: string | null;
  userId: string;
  createdAt: string;
  updatedAt: string;
  tags?: Tag[];
}

export interface Category {
  id: string;
  name: string;
  color: string;
  icon: string | null;
  parentId: string | null;
  depth: number;
  path: string;
  sortOrder: number;
  userId: string;
  children?: Category[];
}

export interface Tag {
  id: string;
  name: string;
  color: string;
  userId: string;
}

export interface ApiResponse<T> {
  data?: T;
  error?: string;
}
