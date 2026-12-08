export type BlogCategory = 'architecture' | 'context' | 'local' | 'product';

export type BlogPost = {
  slug: string;
  category: BlogCategory;
  publishedAt: string;
  readingMinutes: number;
  title: { zh: string; en: string };
  excerpt: { zh: string; en: string };
  authors: string[];
  featured?: boolean;
};

export type UpcomingBlogTopic = {
  id: 'shared-rooms' | 'context-cache' | 'local-nodes' | 'assistant-boundaries';
  category: BlogCategory;
  tone: 'lilac' | 'butter';
  index: string;
};

/** Published engineering essays rendered on `/blog`; add entries here when Issue 01 ships. */
export const PUBLISHED_BLOG_POSTS: readonly BlogPost[] = [];

/** Planned editorial series displayed honestly while Issue 01 is in preparation. */
export const UPCOMING_BLOG_TOPICS: readonly UpcomingBlogTopic[] = [
  { id: 'shared-rooms', category: 'architecture', tone: 'lilac', index: '01' },
  { id: 'context-cache', category: 'context', tone: 'butter', index: '02' },
  { id: 'local-nodes', category: 'local', tone: 'lilac', index: '03' },
  { id: 'assistant-boundaries', category: 'product', tone: 'butter', index: '04' },
];
