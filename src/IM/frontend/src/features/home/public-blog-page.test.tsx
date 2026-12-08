import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../../i18n';
import { useAuthStore } from '../auth/auth-store';
import { PublicBlogPage } from './public-blog-page';
import type { BlogPost } from './blog-posts';

const SAMPLE_POSTS: BlogPost[] = [
  {
    slug: 'shared-rooms',
    category: 'architecture',
    publishedAt: '2026-12-08',
    readingMinutes: 8,
    title: { zh: '共享聊天室架构实录', en: 'Shared room architecture notes' },
    excerpt: { zh: '第一篇已发布测试文章摘要。', en: 'First published engineering essay excerpt.' },
    authors: ['Crewden Engineering'],
    featured: true,
  },
  {
    slug: 'prompt-cache',
    category: 'context',
    publishedAt: '2026-12-05',
    readingMinutes: 6,
    title: { zh: 'Prompt Cache 稳定性实践', en: 'Prompt cache prefix stability' },
    excerpt: { zh: '第二篇已发布测试文章摘要。', en: 'Second published engineering essay excerpt.' },
    authors: ['Crewden Engineering'],
  },
];

describe('PublicBlogPage and site-level navigation', () => {
  beforeEach(() => {
    setLanguage('zh');
    useAuthStore.setState({ user: null, accessToken: null, hydrated: true, hydrationError: false });
  });

  it('renders site-level nav links with Blog active and honest Issue 01 preview when no posts are published', async () => {
    render(
      <MemoryRouter initialEntries={['/blog']}>
        <Routes>
          <Route path="/blog" element={<PublicBlogPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const nav = screen.getByRole('navigation', { name: '产品导航' });
    expect(within(nav).getByRole('link', { name: '产品' })).toHaveAttribute('href', '/about');
    expect(within(nav).getByRole('link', { name: '下载' })).toHaveAttribute('href', '/about#download');
    const blogLink = within(nav).getByRole('link', { name: '博客' });
    expect(blogLink).toHaveAttribute('href', '/blog');
    expect(blogLink).toHaveAttribute('aria-current', 'page');

    expect(screen.getByTestId('blog-issue-preview')).toBeInTheDocument();
    const upcomingGrid = screen.getByTestId('blog-upcoming-grid');
    expect(within(upcomingGrid).getAllByRole('article')).toHaveLength(4);

    // Filter planned topics by Context Engineering
    await userEvent.click(screen.getByRole('button', { name: '上下文工程' }));
    expect(within(upcomingGrid).getAllByRole('article')).toHaveLength(1);
    expect(within(upcomingGrid).getByText(/Prompt Cache/)).toBeInTheDocument();
  });

  it('switches automatically to featured post + archive grid when posts are published and supports English', () => {
    setLanguage('en');

    render(
      <MemoryRouter initialEntries={['/blog']}>
        <Routes>
          <Route path="/blog" element={<PublicBlogPage posts={SAMPLE_POSTS} />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('blog-issue-preview')).not.toBeInTheDocument();
    const featured = screen.getByTestId('blog-featured-post');
    expect(within(featured).getByText('Shared room architecture notes')).toBeInTheDocument();
    expect(screen.getByText('Prompt cache prefix stability')).toBeInTheDocument();
  });
});
