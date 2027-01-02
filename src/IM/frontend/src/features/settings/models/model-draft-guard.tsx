import { useContext } from 'react';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router-dom';
import type { ServiceDraft } from './model-service-editor';

/** Serialize the editable fields of a model service draft for dirty-state detection. */
export function serializeDraftForDirtyCheck(draft: ServiceDraft): string {
  return JSON.stringify({
    provider: draft.provider ?? null,
    source: draft.source,
    display_name: draft.display_name,
    protocol: draft.protocol ?? null,
    base_url: draft.base_url,
    has_api_key: draft.api_key.trim().length > 0,
    models: draft.models.map(({ row_key: _rk, ...rest }) => rest),
  });
}

/** Confirmation dialog shown before leaving or discarding an edited model service draft. */
export function UnsavedDraftModal({
  text,
  onKeepEditing,
  onConfirmLeave,
}: {
  text: (zh: string, en: string) => string;
  onKeepEditing: () => void;
  onConfirmLeave: () => void;
}) {
  return (
    <div
      className="model-discovery-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onKeepEditing();
      }}
    >
      <section
        className="model-unsaved-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-draft-unsaved-title"
      >
        <h3 id="model-draft-unsaved-title">{text('未保存，是否确认退出？', 'Leave without saving?')}</h3>
        <p>{text('离开后，当前填写的模型服务修改将丢失。', 'Your unsaved changes to this model service will be lost.')}</p>
        <div className="model-unsaved-actions">
          <button type="button" onClick={onKeepEditing}>
            {text('继续编辑', 'Keep editing')}
          </button>
          <button type="button" className="model-primary" onClick={onConfirmLeave}>
            {text('确认退出', 'Leave without saving')}
          </button>
        </div>
      </section>
    </div>
  );
}

function DataRouterDraftBlocker({
  when,
  text,
  onProceed,
}: {
  when: boolean;
  text: (zh: string, en: string) => string;
  onProceed: () => void;
}) {
  const blocker = useBlocker(when);
  if (blocker.state !== 'blocked') return null;
  return (
    <UnsavedDraftModal
      text={text}
      onKeepEditing={() => blocker.reset()}
      onConfirmLeave={() => {
        onProceed();
        blocker.proceed();
      }}
    />
  );
}

/** Guard route transitions when a DataRouter is mounted and the model draft has unsaved changes. */
export function ModelDraftRouteBlocker({
  when,
  text,
  onProceed,
}: {
  when: boolean;
  text: (zh: string, en: string) => string;
  onProceed: () => void;
}) {
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  if (!dataRouter) return null;
  return <DataRouterDraftBlocker when={when} text={text} onProceed={onProceed} />;
}
