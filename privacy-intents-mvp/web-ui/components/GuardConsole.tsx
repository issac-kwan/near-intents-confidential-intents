"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AuditBar } from "@/components/AuditBar";
import { Composer } from "@/components/Composer";
import { ErrorBanner } from "@/components/ErrorBanner";
import { MetricsStrip } from "@/components/MetricsStrip";
import { PipelineTimeline } from "@/components/PipelineTimeline";
import { QuoteTable } from "@/components/QuoteTable";
import { TopBar } from "@/components/TopBar";
import { WarnDiffPanel } from "@/components/WarnDiffPanel";
import {
  describeApiError,
  getConfig,
  getReady,
  runPipeline,
  type UiError,
} from "@/lib/client-api";
import { FALLBACK_PROFILES, PRESETS, sortProfiles } from "@/lib/presets";
import { getPlannerStep, getValidatorStep } from "@/lib/steps";
import type {
  ConfigPayload,
  ProfileOption,
  ReadyPayload,
  RunPayload,
  RunRequest,
} from "@/lib/types";

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export default function GuardConsole() {
  const [config, setConfig] = useState<ConfigPayload | null>(null);
  const [ready, setReady] = useState<ReadyPayload | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<UiError | null>(null);
  const [statusNonce, setStatusNonce] = useState(0);
  const [policy, setPolicy] = useState<string>("balanced_defi");
  const [input, setInput] = useState<string>(PRESETS[0].prompt);
  const [result, setResult] = useState<RunPayload | null>(null);
  const [runError, setRunError] = useState<UiError | null>(null);
  const [failedRequest, setFailedRequest] = useState<RunRequest | null>(null);
  const [running, setRunning] = useState(false);
  const [warnAction, setWarnAction] = useState<"sanitize" | "cancel" | null>(null);
  const [lastRequest, setLastRequest] = useState<RunRequest | null>(null);
  const policyInitialized = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function loadStatus() {
      setStatusLoading(true);
      setStatusError(null);
      const [configResult, readyResult] = await Promise.allSettled([
        getConfig(controller.signal),
        getReady(controller.signal),
      ]);
      if (!active) return;

      if (configResult.status === "fulfilled") {
        const nextConfig = configResult.value;
        setConfig(nextConfig);
        const names = nextConfig.profiles.map((profile) => profile.name);
        if (!policyInitialized.current) {
          policyInitialized.current = true;
          setPolicy(
            names.includes(nextConfig.default_profile)
              ? nextConfig.default_profile
              : (names[0] ?? "balanced_defi"),
          );
        } else {
          setPolicy((previous) => (names.includes(previous) ? previous : nextConfig.default_profile));
        }
      } else if (!isAbortError(configResult.reason)) {
        setStatusError(describeApiError(configResult.reason));
      }

      if (readyResult.status === "fulfilled") {
        setReady(readyResult.value);
      } else if (!isAbortError(readyResult.reason)) {
        setReady(null);
        setStatusError((previous) => previous ?? describeApiError(readyResult.reason));
      }

      if (active) setStatusLoading(false);
    }

    let pollTimer: number | null = null;

    async function refreshReady() {
      try {
        const nextReady = await getReady(controller.signal);
        if (active) setReady(nextReady);
      } catch (error) {
        if (!isAbortError(error) && active) setReady(null);
      }
    }

    void loadStatus().then(() => {
      if (!active) return;
      pollTimer = window.setInterval(() => {
        void refreshReady();
      }, 20_000);
    });
    return () => {
      active = false;
      if (pollTimer !== null) window.clearInterval(pollTimer);
      controller.abort();
    };
  }, [statusNonce]);

  const profiles: ProfileOption[] = useMemo(() => {
    if (config?.profiles?.length) return sortProfiles(config.profiles);
    return FALLBACK_PROFILES;
  }, [config]);

  const busy = running || warnAction !== null;

  async function execute(
    request: RunRequest,
    options: { preserveResult?: boolean } = {},
  ) {
    if (running || warnAction !== null) return;
    const action = request.warn_action === "cancel" ? "cancel" : request.warn_action === "sanitize" ? "sanitize" : null;
    if (action) {
      setWarnAction(action);
    } else {
      setRunning(true);
    }
    setRunError(null);
    setFailedRequest(null);
    if (!options.preserveResult) setResult(null);
    setLastRequest(request);

    try {
      const payload = await runPipeline(request);
      setResult(payload);
    } catch (error) {
      setRunError(describeApiError(error));
      setFailedRequest(request);
    } finally {
      setRunning(false);
      setWarnAction(null);
    }
  }

  function handleRun() {
    if (busy) return;
    if (!input.trim()) {
      setRunError({
        title: "Prompt required",
        message:
          "Enter a natural-language swap request or a JSON intent object (for example, Swap 100 USDT (BSC) to BNB (BSC) privately).",
      });
      setFailedRequest(null);
      return;
    }
    void execute({ input: input.trim(), policy });
  }

  function handleApprove() {
    if (!lastRequest || busy) return;
    void execute(
      { input: lastRequest.input, policy: lastRequest.policy, warn_action: "sanitize" },
      { preserveResult: true },
    );
  }

  function handleCancel() {
    if (!lastRequest || busy) return;
    void execute(
      { input: lastRequest.input, policy: lastRequest.policy, warn_action: "cancel" },
      { preserveResult: true },
    );
  }

  function handleRetry() {
    if (!failedRequest || busy) return;
    void execute(failedRequest, { preserveResult: Boolean(result) });
  }

  const validatorStep = result ? getValidatorStep(result.steps) : undefined;
  const plannerStep = result ? getPlannerStep(result.steps) : undefined;

  return (
    <div className="surface-canvas relative min-h-screen">
      <div className="hero-glow" aria-hidden="true" />
      <TopBar
        config={config}
        ready={ready}
        profiles={profiles}
        loading={statusLoading}
        statusError={Boolean(statusError)}
        policy={policy}
        onPolicyChange={setPolicy}
        onRetryStatus={() => setStatusNonce((previous) => previous + 1)}
        requestId={result?.request_id ?? null}
      />

      <main className="relative z-10 mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-4 pt-5 pb-12 lg:px-6 lg:pb-14">
        {statusError ? (
          <ErrorBanner
            error={statusError}
            onRetry={() => setStatusNonce((previous) => previous + 1)}
            retryLabel="Reconnect"
          />
        ) : null}

        <Composer value={input} onChange={setInput} onRun={handleRun} running={busy} />

        {runError ? (
          <ErrorBanner
            error={runError}
            onRetry={failedRequest ? handleRetry : undefined}
            retryLabel="Retry request"
          />
        ) : null}

        <PipelineTimeline result={result} />

        {result && result.pending_warn && result.warn_review ? (
          <WarnDiffPanel
            result={result}
            busyAction={warnAction}
            onApprove={handleApprove}
            onCancel={handleCancel}
          />
        ) : null}

        {result && validatorStep ? (
          <QuoteTable
            validator={validatorStep.output}
            plannerIntent={plannerStep?.output?.intent ?? null}
            mode={result.mode ?? config?.mode ?? null}
          />
        ) : null}

        {result ? <AuditBar result={result} /> : null}

        <MetricsStrip />
      </main>
    </div>
  );
}
