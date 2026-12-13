import { selectMainRuntime } from '@nano/product-contracts/worker-runtimes';
import { useState } from 'react';
import { useTranslation } from '../../i18n';
import type { SetupStatus } from '../onboarding/onboarding-api';

/** Keep the model shown at PA confirmation and the model submitted together. */
export function useAssistantModel(nodeId: string | undefined, setup?: SetupStatus) {
  const { t } = useTranslation();
  const [selection, setSelection] = useState<{nodeId: string | undefined; model: string}>();
  const models = setup?.models ?? [];
  const recommended = selectMainRuntime(models.map(m => m.model), setup?.default_model, setup?.main_runtimes);
  const selected = selection?.nodeId === nodeId && models.some(m => m.model === selection?.model)
    ? selection?.model : recommended?.default_model;
  const field = models.length > 1 ? (
    <select className="im-input" aria-label={t('agents.form.access.model')} value={selected ?? ''}
      onChange={event => setSelection({nodeId, model: event.target.value})}>
      {models.map(m => <option key={m.model} value={m.model}>{m.display_name || m.model}</option>)}
    </select>
  ) : models[0]?.display_name || selected;
  return {runtime: recommended?.main_runtime, model: selected, field};
}
