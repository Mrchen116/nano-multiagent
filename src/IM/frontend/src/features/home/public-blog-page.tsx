import '@fontsource-variable/inter';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, BookOpen } from 'lucide-react';
import { NanoBrand } from '../../app/shell/nano-brand';
import { useTranslation } from '../../i18n';
import { ProductHeader } from './product-header';
import {
  PUBLISHED_BLOG_POSTS,
  UPCOMING_BLOG_TOPICS,
  type BlogCategory,
  type BlogPost,
} from './blog-posts';
import './public-home.css';
import './public-blog-page.css';

type FilterValue = 'all' | BlogCategory;

const CATEGORIES: readonly FilterValue[] = ['all', 'architecture', 'context', 'local', 'product'];

/** Render Crewden's public engineering journal at `/blog` with ready-to-publish editorial layout. */
export function PublicBlogPage({
  posts = PUBLISHED_BLOG_POSTS,
}: {
  posts?: readonly BlogPost[];
}) {
  const { t, i18n } = useTranslation();
  const [activeCategory, setActiveCategory] = useState<FilterValue>('all');
  const locale: 'zh' | 'en' = i18n.language?.startsWith('zh') ? 'zh' : 'en';

  const filteredPosts = activeCategory === 'all'
    ? posts
    : posts.filter(post => post.category === activeCategory);
  const featuredPost = filteredPosts.find(post => post.featured) ?? filteredPosts[0];
  const restPosts = featuredPost ? filteredPosts.filter(post => post.slug !== featuredPost.slug) : [];

  const filteredTopics = activeCategory === 'all'
    ? UPCOMING_BLOG_TOPICS
    : UPCOMING_BLOG_TOPICS.filter(topic => topic.category === activeCategory);

  return (
    <div className="public-home public-blog product-entry">
      <a className="crew-skip" href="#blog-main">{t('publicHome.skip')}</a>
      <ProductHeader page="blog" />

      <main id="blog-main">
        <section className="crew-blog-hero" aria-labelledby="blog-title">
          <div className="crew-shell">
            <div className="crew-blog-masthead">
              <span className="crew-blog-eyebrow">
                <BookOpen size={13} strokeWidth={2} aria-hidden="true" />
                {t('crewdenBlog.eyebrow')}
              </span>
              <h1 id="blog-title">{t('crewdenBlog.title')}</h1>
              <p className="crew-blog-subtitle">{t('crewdenBlog.subtitle')}</p>

              <div className="crew-blog-filters" role="group" aria-label={t('crewdenBlog.filterAria')}>
                {CATEGORIES.map(category => (
                  <button
                    key={category}
                    type="button"
                    className="crew-blog-filter"
                    aria-pressed={activeCategory === category}
                    onClick={() => setActiveCategory(category)}
                  >
                    {t(`crewdenBlog.categories.${category}`)}
                  </button>
                ))}
              </div>
            </div>

            {posts.length === 0 ? (
              <section className="crew-blog-lead crew-blog-lead--upcoming" data-testid="blog-issue-preview">
                <div className="crew-blog-lead-plate" aria-hidden="true">
                  <div className="crew-blog-plate-grid" />
                  <div className="crew-blog-plate-diagram">
                    <div className="crew-blog-plate-pill crew-blog-plate-pill--lilac">
                      {t('crewdenBlog.plate.pillLeft')}
                    </div>
                    <div className="crew-blog-plate-connector" />
                    <div className="crew-blog-plate-pill crew-blog-plate-pill--butter">
                      {t('crewdenBlog.plate.pillRight')}
                    </div>
                  </div>
                  <div className="crew-blog-plate-foot">
                    <span>ISSUE 01</span>
                    <span>CREWDEN ENGINEERING</span>
                  </div>
                </div>

                <div className="crew-blog-lead-copy">
                  <div className="crew-blog-meta">
                    <span className="crew-blog-status-pill">{t('crewdenBlog.empty.badge')}</span>
                    <span>{t('crewdenBlog.empty.edition')}</span>
                  </div>
                  <h2>{t('crewdenBlog.empty.title')}</h2>
                  <p>{t('crewdenBlog.empty.description')}</p>
                  <div className="crew-blog-lead-actions">
                    <Link className="crew-primary" to="/about#walkthrough">
                      {t('crewdenBlog.empty.primaryCta')}
                      <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
                    </Link>
                    <Link className="crew-secondary-cta" to="/about">
                      {t('crewdenBlog.empty.secondaryCta')}
                    </Link>
                  </div>
                </div>
              </section>
            ) : featuredPost ? (
              <article className="crew-blog-lead" data-testid="blog-featured-post">
                <div className="crew-blog-lead-plate" aria-hidden="true">
                  <span className="crew-blog-plate-kicker">
                    {t(`crewdenBlog.categories.${featuredPost.category}`)}
                  </span>
                </div>
                <div className="crew-blog-lead-copy">
                  <div className="crew-blog-meta">
                    <span className="crew-blog-cat crew-blog-cat--lilac">
                      {t(`crewdenBlog.categories.${featuredPost.category}`)}
                    </span>
                    <time dateTime={featuredPost.publishedAt}>{featuredPost.publishedAt}</time>
                    <span>{t('crewdenBlog.readingTime', { minutes: featuredPost.readingMinutes })}</span>
                  </div>
                  <h2>{featuredPost.title[locale]}</h2>
                  <p>{featuredPost.excerpt[locale]}</p>
                  <div className="crew-blog-authors">{featuredPost.authors.join(' · ')}</div>
                </div>
              </article>
            ) : null}
          </div>
        </section>

        <section className="crew-band crew-band--warm" aria-labelledby="blog-series-title">
          <div className="crew-shell">
            {posts.length > 0 ? (
              <>
                <div className="crew-blog-section-head">
                  <h2 id="blog-series-title">{t('crewdenBlog.archiveTitle')}</h2>
                  <p>{t('crewdenBlog.archiveSubtitle')}</p>
                </div>
                {restPosts.length > 0 ? (
                  <div className="crew-blog-grid">
                    {restPosts.map(post => (
                      <article key={post.slug} className="crew-blog-card">
                        <div className="crew-blog-meta">
                          <span className="crew-blog-cat crew-blog-cat--lilac">
                            {t(`crewdenBlog.categories.${post.category}`)}
                          </span>
                          <time dateTime={post.publishedAt}>{post.publishedAt}</time>
                        </div>
                        <h3>{post.title[locale]}</h3>
                        <p>{post.excerpt[locale]}</p>
                      </article>
                    ))}
                  </div>
                ) : (
                  <p className="crew-blog-empty-filter">{t('crewdenBlog.emptyFilter')}</p>
                )}
              </>
            ) : (
              <>
                <div className="crew-blog-section-head">
                  <div>
                    <h2 id="blog-series-title">{t('crewdenBlog.upcoming.title')}</h2>
                    <p>{t('crewdenBlog.upcoming.subtitle')}</p>
                  </div>
                  <span className="crew-blog-series-note">{t('crewdenBlog.upcoming.note')}</span>
                </div>

                <div className="crew-blog-grid" data-testid="blog-upcoming-grid">
                  {filteredTopics.map(topic => (
                    <article key={topic.id} className="crew-blog-card">
                      <div className="crew-blog-card-top">
                        <span className={`crew-blog-cat crew-blog-cat--${topic.tone}`}>
                          {t(`crewdenBlog.categories.${topic.category}`)}
                        </span>
                        <span className="crew-blog-card-index">{topic.index}</span>
                      </div>
                      <h3>{t(`crewdenBlog.upcoming.topics.${topic.id}.title`)}</h3>
                      <p>{t(`crewdenBlog.upcoming.topics.${topic.id}.summary`)}</p>
                      <div className="crew-blog-card-foot">
                        <span>{t('crewdenBlog.upcoming.statusLabel')}</span>
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>
      </main>

      <footer className="crew-footer">
        <div className="crew-footer-inner">
          <Link to="/about" aria-label={t('publicHome.home')}><NanoBrand variant="desktop" /></Link>
          <span>{t('crewdenHome.footer')}</span>
          <Link to="/about">{t('crewdenStory.nav.product')}</Link>
          <Link to="/about#download">{t('crewdenStory.nav.download')}</Link>
          <Link to="/about#questions">{t('crewdenStory.nav.faq')}</Link>
          <Link to="/login">{t('publicHome.signIn')}</Link>
        </div>
      </footer>
    </div>
  );
}
