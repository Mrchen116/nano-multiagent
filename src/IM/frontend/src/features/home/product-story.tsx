import { ChevronDown } from 'lucide-react';
import { useTranslation } from '../../i18n';
import type { PublicInstallMaterials } from '../onboarding/onboarding-api';
import { PublicDownloadSection } from './public-download-section';
import './product-story.css';

/** Act 4 (Unified Getting Started + Download) and Act 5 (Complete 6-Question FAQ). */
export function ProductStorySections({ materials }: { materials: PublicInstallMaterials | null }) {
  const { t } = useTranslation();
  const text = (key: string) => t(`crewdenStory.${key}`);

  return (
    <>
      <section className="crew-band crew-band--warm" id="getting-started" aria-labelledby="crew-setup-title">
        <div className="crew-shell">
          <div className="crew-section-head">
            <h2 id="crew-setup-title">{text('setup.title')}</h2>
            <p>{text('setup.intro')}</p>
          </div>

          <ol className="crew-setup-steps">
            {(['account', 'computer', 'assistant'] as const).map((key, index) => (
              <li key={key}>
                <span className="crew-step-num">{String(index + 1).padStart(2, '0')}</span>
                <h3>{text(`setup.${key}.title`)}</h3>
                <p>{text(`setup.${key}.body`)}</p>
              </li>
            ))}
          </ol>

          <PublicDownloadSection materials={materials} requirementsText={text('setup.requirements')} />
        </div>
      </section>

      <section className="crew-band crew-band--white" id="questions" aria-labelledby="crew-questions-title">
        <div className="crew-shell crew-faq-grid">
          <div className="crew-faq-head">
            <h2 id="crew-questions-title">{text('questions.title')}</h2>
            <p>{text('questions.intro')}</p>
          </div>
          <div className="crew-questions">
            {(['solo', 'ready', 'models', 'privacy', 'offline', 'roles'] as const).map((key, index) => (
              <details key={key} open={index === 0}>
                <summary>
                  <span>{text(`questions.${key}.question`)}</span>
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <p>{text(`questions.${key}.answer`)}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
