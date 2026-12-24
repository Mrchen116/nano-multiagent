import {wkState, wkActionEvent, wkStatus, wkStatusFunction, wkOperations} from '@nano/product-contracts/window-bridge';
import React, { Component, useCallback, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Renderer, type ActionEvent } from '@openuidev/react-lang';
import { ThemeProvider } from '@openuidev/react-ui';
import '@openuidev/react-ui/defaults.css';
import '@openuidev/react-ui/components.css';
import { interactiveLibrary } from '../features/chat/interactive/renderer-library';
import { nativeRequest } from './bridge';
import { CardAttachmentImage } from '../features/chat/interactive/open-intelligent-ui/attachment-images';
import { NativeAttachmentImage } from './attachment-image';
import './style.css';

type Configuration = typeof wkOperations.ready.reply._output;

class Boundary extends Component<React.PropsWithChildren, {failed: boolean}> {
  state = {failed: false};
  static getDerivedStateFromError() { return {failed: true}; }
  componentDidCatch(error: Error) { void nativeRequest({type: 'error', message: error.message}); }
  render() { return this.state.failed ? <p role="alert">无法呈现交互内容，请阅读消息正文。</p> : this.props.children; }
}

function Card({config}: {config: Configuration}) {
  const [disabled, setDisabled] = useState(config.disabled);
  window[wkStatusFunction] = value => setDisabled(wkStatus.parse(value).disabled);
  const label = React.useRef('');
  // Refs persist through host status changes; Renderer owns reactive local state.
  const state = React.useRef<Record<string,unknown>>(config.state);
  const touched = React.useRef(false);
  const sequence = React.useRef(0);
  const visibleImages = React.useRef(new Map<number, number>());
  const [canPreview, setCanPreview] = useState(false);
  const onAttachmentVisibility = useCallback((index: number, visible: boolean) => {
    const current = visibleImages.current;
    const previous = current.get(index) ?? 0;
    const count = previous + (visible ? 1 : -1);
    if (count > 0) current.set(index, count);
    else current.delete(index);
    if ((previous > 0) !== (count > 0)) {
      void nativeRequest({type: 'attachment-visible', index, visible: count > 0}).catch(() => undefined);
    }
    setCanPreview(current.size > 0);
  }, []);
  function allowInput(event: React.SyntheticEvent) {
    if (event.target instanceof Element && event.target.closest('[data-attachment-preview]')) return false;
    if (disabled) {
      event.preventDefault();
      event.stopPropagation();
      return false;
    }
    touched.current = true;
    return true;
  }
  function report() {
    return {state: wkState.parse(state.current), touched: touched.current, sequence: ++sequence.current};
  }
  async function action(event: ActionEvent) {
    if (disabled) return;
    try { await nativeRequest({type: 'action', event:wkActionEvent.parse(event), label: label.current, ...report()}); }
    catch (error) { await nativeRequest({type: 'error', message: String(error)}); }
  }
  const tools = React.useMemo(() => Object.fromEntries((['conversation_messages', 'continue_conversation'] as const).map(name => [name,
    (args: Record<string, unknown>) => nativeRequest({type: 'tool', name, args:wkState.parse(args), label: label.current, ...report()}),
  ])), []);
  return <section className="native-card" onPointerDownCapture={allowInput}
    onKeyDownCapture={event => { if (event.key !== 'Tab') allowInput(event); }} onChangeCapture={allowInput}
    onClickCapture={event => {
      if (!allowInput(event)) return;
      const target = event.target instanceof Element ? event.target.closest('button,[role="button"],a') : null;
      label.current = (target?.getAttribute('aria-label') || target?.textContent || '').trim();
      // WKWebView resolves root-relative anchors against the file bundle and
      // rejects them before the navigation delegate can hand them to iOS.
      const url = target instanceof HTMLAnchorElement ? target.getAttribute('href') : null;
      if (url?.startsWith('/')) {
        event.preventDefault();
        if (!url.startsWith('//') && !url.includes('\\')) {
          void action({type: 'open_url', params: {url}, humanFriendlyMessage: label.current});
        }
      }
    }}>
    <fieldset disabled={disabled} inert={disabled && !canPreview}>
      <CardAttachmentImage.Provider value={(index, alt) =>
        <NativeAttachmentImage key={index} index={index} alt={alt} onVisibility={onAttachmentVisibility} />}>
      <ThemeProvider mode="light" cssSelector=".native-card">
        <Renderer response={config.source} library={interactiveLibrary} initialState={config.state}
          toolProvider={tools} publishObservability={false}
          onParseResult={parsed => {
            state.current = {...parsed?.stateDeclarations, ...state.current};
            void nativeRequest({type: 'state', ...report()});
          }}
          onStateUpdate={value => {state.current = value; void nativeRequest({type: 'state', ...report()});}}
          onAction={event => {void action(event);}}
          onError={errors => {
            if (errors.length) void nativeRequest({type: 'error', message: errors.map(error => error.message).join('\n')});
          }} />
      </ThemeProvider>
      </CardAttachmentImage.Provider>
    </fieldset>
  </section>;
}

async function start() {
  const config = await nativeRequest({type: 'ready'});
  createRoot(document.getElementById('root')!).render(<Boundary><Card config={config}/></Boundary>);
  let last = 0;
  new ResizeObserver(() => {
    const height = Math.ceil(document.getElementById('root')!.getBoundingClientRect().height);
    if (height !== last) {last = height; void nativeRequest({type: 'height', height});}
  }).observe(document.getElementById('root')!);
}
void start();
