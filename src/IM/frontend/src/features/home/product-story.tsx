import { ChevronDown } from 'lucide-react';
import { useTranslation } from '../../i18n';
import type { PublicInstallMaterials } from '../onboarding/onboarding-api';
import { PublicDownloadSection } from './public-download-section';
import { AssistantPortrait } from './showcase-illustrations';
import './product-story.css';

const SETUP_STEP_META: readonly {
  key: 'account' | 'computer' | 'assistant';
  personal: boolean;
  variant: number;
}[] = [
  { key: 'account', personal: true, variant: 0 },
  { key: 'computer', personal: false, variant: 5 },
  { key: 'assistant', personal: false, variant: 2 },
];

/** Act 4 (Unified Getting Started + Download) and Act 5 (Confident 6-Question Tactile FAQ). */
export function ProductStorySections({ materials }: { materials: PublicInstallMaterials | null }) {
  const { t } = useTranslation();
  const text = (key: string) => t(`crewdenStory.${key}`);

  return (
    <>
      <section className="crew-band crew-band--white" id="getting-started" aria-labelledby="crew-setup-title">
        <div className="crew-shell">
          <div className="crew-section-head">
            <div className="crew-story-title-group">
              <span className="crew-story-sticker">{text('setup.sticker')}</span>
              <h2 id="crew-setup-title">{text('setup.title')}</h2>
            </div>
            <p>{text('setup.intro')}</p>
          </div>

          <ol className="crew-setup-steps">
            {SETUP_STEP_META.map((step, index) => (
              <li key={step.key} className={`crew-setup-card crew-setup-card--${index + 1}`}>
                <div className="crew-step-head">
                  <span className="crew-step-buddy" aria-hidden="true">
                    <AssistantPortrait personal={step.personal} variant={step.variant} size={36} />
                  </span>
                  <span className={`crew-step-num crew-step-num--${index + 1}`}>
                    {String(index + 1).padStart(2, '0')}
                  </span>
                </div>
                <h3>{text(`setup.${step.key}.title`)}</h3>
                <p>{text(`setup.${step.key}.body`)}</p>
              </li>
            ))}
          </ol>

          <PublicDownloadSection materials={materials} requirementsText={text('setup.requirements')} />
        </div>
      </section>

      <section className="crew-band crew-band--warm" id="questions" aria-labelledby="crew-questions-title">
        <div className="crew-shell crew-faq-grid">
          <div className="crew-faq-head">
            <div className="crew-faq-badge-row">
              <span className="crew-faq-buddy" aria-hidden="true">
                <AssistantPortrait personal variant={3} size={40} />
              </span>
              <span className="crew-story-sticker crew-story-sticker--lilac">{text('questions.sticker')}</span>
            </div>
            <h2 id="crew-questions-title">{text('questions.title')}</h2>
          </div>
          <div className="crew-questions">
            {(['solo', 'ready', 'models', 'privacy', 'offline', 'roles'] as const).map(key => (
              <details key={key}>
                <summary>
                  <span>{text(`questions.${key}.question`)}</span>
                  <span className="crew-faq-chevron" aria-hidden="true">
                    <ChevronDown size={16} />
                  </span>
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
