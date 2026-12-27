import { NextRequest, NextResponse } from "next/server";
import { rejectIfLanRequest } from "@/lib/lan-auth";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import {
  BUILTIN_LOCAL_PROVIDERS,
  EXTERNAL_LOCAL_WARNING_TEXT,
  PROVIDER_PRESETS,
  type ModelExecutionMode,
  type ProviderProtocol,
} from "@/lib/models-catalog";
import {
  PROVIDER_ID_RE,
  deleteOrbitProvider,
  detectOpenCodeCliInstalled,
  getProviderTrustSummary,
  listOrbitProvidersPublic,
  readOpenCodeAndOrbitCatalog,
  readProviderSecretInternal,
  refreshOpenCodeLiveModelsAsync,
  sanitizeModelIds,
  setModelTrustOverride,
  setProviderTrustOverride,
  upsertOrbitProvider,
  validateProviderBaseUrl,
} from "@/lib/providers-registry";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function probeProviderConnection(input: {
  id?: string;
  protocol?: ProviderProtocol;
  base_url: string;
  api_key?: string;
  model?: string;
}): Promise<NextResponse> {
  const urlCheck = validateProviderBaseUrl(input.base_url);
  if (!urlCheck.ok) {
    return NextResponse.json(
      { ok: false, error: "invalid_base_url", reason: urlCheck.reason },
      { status: 400 }
    );
  }
  const protocol: ProviderProtocol =
    input.protocol === "google_gemini" ? "google_gemini" : "openai_compatible";
  const providedKey =
    typeof input.api_key === "string" && input.api_key.trim()
      ? input.api_key.trim()
      : input.id && PROVIDER_ID_RE.test(input.id.trim().toLowerCase())
        ? readProviderSecretInternal(input.id.trim().toLowerCase())
        : null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort("probe_timeout"), 12_000);
  const startedAt = Date.now();
  try {
    const targetUrl =
      protocol === "google_gemini"
        ? `${urlCheck.normalized}/models`
        : `${urlCheck.normalized}/models`;
    const headers: Record<string, string> = {};
    if (providedKey) {
      if (protocol === "google_gemini") {
        headers["x-goog-api-key"] = providedKey;
      } else {
        headers.Authorization = `Bearer ${providedKey}`;
      }
    }
    const res = await fetch(targetUrl, {
      method: "GET",
      headers,
      redirect: "error",
      signal: ctrl.signal,
    });
    const latencyMs = Date.now() - startedAt;
    // Never echo upstream body (SSRF data-leak defense)
    return NextResponse.json({
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      latency_ms: latencyMs,
      is_external_url: urlCheck.isExternal,
    });
  } catch (err) {
    return NextResponse.json({
      ok: false,
      status: 0,
      latency_ms: Date.now() - startedAt,
      error: err instanceof Error ? err.name : "connection_failed",
      is_external_url: urlCheck.isExternal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
  if (forceRefresh) {
    await refreshOpenCodeLiveModelsAsync(true);
  }
  const trust = getProviderTrustSummary();
  const { opencodeLiveProviders, connectedProviders } =
    readOpenCodeAndOrbitCatalog({ forceRefresh: false });
  return NextResponse.json({
    providers: listOrbitProvidersPublic(),
    opencode_live_providers: opencodeLiveProviders,
    connected_providers: connectedProviders,
    presets: PROVIDER_PRESETS,
    opencode_installed: detectOpenCodeCliInstalled(),
    trusted_local_providers: trust.trustedLocalProviders,
    untrusted_local_overrides: trust.untrustedOverrides,
    model_trust_overrides: trust.modelTrustOverrides,
    direct_api_providers: trust.directApiProviders,
    external_local_providers: trust.externalLocalProviders,
  });
}

export async function POST(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: {
    action?: string;
    id?: string;
    name?: string;
    protocol?: ProviderProtocol;
    execution_mode?: ModelExecutionMode;
    base_url?: string;
    api_key?: string;
    clear_api_key?: boolean;
    models?: unknown;
    model?: string;
    trusted_local?: boolean;
    confirm_external_local?: boolean;
    enabled?: boolean;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (body.action === "test") {
    return probeProviderConnection({
      id: body.id,
      protocol: body.protocol,
      base_url: String(body.base_url ?? ""),
      api_key: body.api_key,
      model: body.model,
    });
  }

  if (body.action === "set_trust") {
    const targetId = String(body.id ?? "")
      .trim()
      .toLowerCase();
    if (!PROVIDER_ID_RE.test(targetId)) {
      return NextResponse.json(
        { error: "invalid_provider_id" },
        { status: 400 }
      );
    }
    const trustFlag = body.trusted_local === true;
    const isBuiltIn = (BUILTIN_LOCAL_PROVIDERS as readonly string[]).includes(
      targetId
    );
    if (trustFlag && !isBuiltIn && body.confirm_external_local !== true) {
      return NextResponse.json(
        {
          error: "confirm_external_local_required",
          is_external_url: true,
          warning: EXTERNAL_LOCAL_WARNING_TEXT,
        },
        { status: 400 }
      );
    }
    const updated = setProviderTrustOverride(targetId, trustFlag);
    const trust = getProviderTrustSummary();
    return NextResponse.json({
      ok: true,
      override: updated,
      trusted_local_providers: trust.trustedLocalProviders,
      untrusted_local_overrides: trust.untrustedOverrides,
      model_trust_overrides: trust.modelTrustOverrides,
    });
  }

  if (body.action === "set_model_trust") {
    const rawModel = String(body.model ?? "").trim().toLowerCase();
    const slash = rawModel.indexOf("/");
    const provPart = slash > 0 ? rawModel.slice(0, slash) : "";
    if (!provPart || !PROVIDER_ID_RE.test(provPart)) {
      return NextResponse.json(
        { error: "invalid_model_id" },
        { status: 400 }
      );
    }
    const trustFlag = body.trusted_local === true;
    const isBuiltIn = (BUILTIN_LOCAL_PROVIDERS as readonly string[]).includes(
      provPart
    );
    if (trustFlag && !isBuiltIn && body.confirm_external_local !== true) {
      return NextResponse.json(
        {
          error: "confirm_external_local_required",
          is_external_url: true,
          warning: EXTERNAL_LOCAL_WARNING_TEXT,
        },
        { status: 400 }
      );
    }
    try {
      const updated = setModelTrustOverride(rawModel, trustFlag);
      const trust = getProviderTrustSummary();
      return NextResponse.json({
        ok: true,
        override: updated,
        trusted_local_providers: trust.trustedLocalProviders,
        untrusted_local_overrides: trust.untrustedOverrides,
        model_trust_overrides: trust.modelTrustOverrides,
      });
    } catch {
      return NextResponse.json({ error: "invalid_model_id" }, { status: 400 });
    }
  }

  const id = String(body.id ?? "")
    .trim()
    .toLowerCase();
  if (!PROVIDER_ID_RE.test(id)) {
    return NextResponse.json(
      {
        error: "invalid_provider_id",
        message: "Provider ID must use lowercase letters, digits, '-' or '_' (max 48 chars).",
      },
      { status: 400 }
    );
  }

  const baseUrl = String(body.base_url ?? "").trim();
  const urlCheck = validateProviderBaseUrl(baseUrl);
  if (!urlCheck.ok) {
    return NextResponse.json(
      { error: "invalid_base_url", reason: urlCheck.reason },
      { status: 400 }
    );
  }

  const models = sanitizeModelIds(body.models);
  if (models.length === 0) {
    return NextResponse.json(
      { error: "models_required", message: "At least one valid model ID is required." },
      { status: 400 }
    );
  }

  const trustedLocal = body.trusted_local === true;
  if (trustedLocal && urlCheck.isExternal && body.confirm_external_local !== true) {
    return NextResponse.json(
      {
        error: "confirm_external_local_required",
        is_external_url: true,
        warning: EXTERNAL_LOCAL_WARNING_TEXT,
      },
      { status: 400 }
    );
  }

  const saved = upsertOrbitProvider({
    id,
    name: body.name,
    protocol: body.protocol,
    execution_mode: body.execution_mode,
    base_url: urlCheck.normalized,
    api_key: body.api_key,
    clear_api_key: body.clear_api_key,
    models,
    trusted_local: trustedLocal,
    enabled: body.enabled,
  });

  return NextResponse.json({
    ok: true,
    provider: saved,
    ...(trustedLocal && urlCheck.isExternal
      ? { warning: EXTERNAL_LOCAL_WARNING_TEXT }
      : {}),
  });
}

export async function DELETE(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  const id = String(req.nextUrl.searchParams.get("id") ?? "")
    .trim()
    .toLowerCase();
  if (!PROVIDER_ID_RE.test(id)) {
    return NextResponse.json({ error: "invalid_provider_id" }, { status: 400 });
  }
  const result = deleteOrbitProvider(id);
  return NextResponse.json({
    ok: true,
    deleted: result.deleted,
    reset_bots: result.reset_bots,
    reset_targets: result.reset_targets,
  });
}
