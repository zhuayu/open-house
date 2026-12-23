'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { installErrorHandlers } from '../../src/analytics/error-tracking';
import { MatrixLoader } from '../../src/components/MatrixLoader';
import { installWebObservability } from '../../src/observability/install';
import { OpenHouseAccountProvider } from '../../src/providers/open-house-account';
import { installChatScrollExperiments } from '../../src/runtime/chat-scroll-experiments';
import { installChatScrollTakeover } from '../../src/runtime/chat-scroll-takeover';
import { bootWorkbench } from '../../src/runtime/harness-web.mjs';

// Install browser exception handlers at module-load time, before any other
// client code can throw. The hooks buffer events until AnalyticsProvider
// finishes `bootstrapExceptionTracking()` with the PostHog key, so even
// errors thrown during the dynamic import of `src/App` are captured.
installErrorHandlers();

// Install the rest of the observability surface (long tasks, white-screen
// detector, resource-error capture, boot timing, visibility tracking).
// Same buffer + consent-bypass transport as the exception handler above
// so events fired before AnalyticsProvider initialises still flush.
installWebObservability();

// The white-screen detector excludes this loading state during both
// Harness activation and the client-only product import.
function LoadingShell() {
  return (
    <div className="od-loading-shell">
      <MatrixLoader />
      <span>Loading openhouse…</span>
    </div>
  );
}

const App = dynamic(() => import('../../src/App').then((m) => m.App), {
  ssr: false,
  loading: LoadingShell,
});

export function ClientApp() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [failure, setFailure] = useState<Error | null>(null);

  useEffect(() => {
    const life = new AbortController();
    const ready = bootWorkbench(document.body, {
      installChatScrollExperiments,
      installChatScrollTakeover,
      onActive: (name) => performance.mark('open-house:web:' + name),
      mount(container) {
        setTarget(container);
        performance.mark('open-house:web:mounted');
        return () => {
          if (!life.signal.aborted) setTarget(null);
        };
      },
    }, life.signal);
    void ready.catch((error: unknown) => {
      if (!life.signal.aborted) setFailure(error instanceof Error ? error : new Error(String(error)));
    });
    return () => {
      life.abort();
      void ready.then((dispose) => dispose(), () => undefined).catch(console.error);
    };
  }, []);

  if (failure) throw failure;
  // Keep the Next root's I18n and analytics contexts. Harness controls the
  // mount point without a second React runtime or a layout wrapper.
  return target ? createPortal(
    process.env.NEXT_PUBLIC_OPEN_HOUSE_AUTH === '1'
      ? <OpenHouseAccountProvider><App /></OpenHouseAccountProvider>
      : <App />,
    target,
  ) : <LoadingShell />;
}
