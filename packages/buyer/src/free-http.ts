// Loopback-only complete/streaming chat compatibility; validates input before selection or prompt transmission.
// Responses and errors contain no transport details; request content is never persisted.
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';

import {
  BUYER_LIMITS,
  HTTP_STATUS,
  LOCALHOST,
  PORTS,
  ROUTES,
} from '@gyblos/config';
import type { BuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  FREE_EXECUTION,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';
import type {
  DiagnosticSink,
  DiagnosticTiming,
} from '@gyblos/runtime/diagnostics';
import { acceptLoopbackHost } from '@gyblos/runtime/loopback-host';
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';

import { buyerApiCaller } from './api-key-caller';
import { buyerApiKeyExecutors } from './api-key-execution';
import { answerBuyerChallenge } from './buyer-proof';
import { withReread } from './catalog-reread';
import { settingsFor } from './catalog-routes';
import { admitChat } from './chat-admission';
import {
  chatApi,
  defaultChatApi,
  estimatedTokens,
  isCountTokensRoute,
  isModelsRoute,
  modelList,
  type ChatApi,
} from './chat-api';
import { readBody } from './chat-body';
import { replyError, replyJson, type ChatErrorClassifier } from './chat-errors';
import { expireChat, streamFormat } from './chat-expiry';
import { routedInput, type ChatSettings } from './chat-route-input';
import { stoppedResult, stoppingStream } from './chat-stop';
import { CHAT_ROUTES, FREE_BUYER, FREE_BUYER_CODES } from './constants';
import {
  createDesktopApi,
  desktopApiPolicy,
  type BuyerDesktopOptions,
} from './desktop-api';
import { FreeBuyerError } from './free-chat';
import {
  executeFreeSse,
  shownResult,
  type ChatExecutors,
  type ChatStreamFormat,
  type FreeChatExecutor,
  type FreeChatStreamExecutor,
} from './free-sse';
import { httpDiagnostics, httpRequestLifecycle } from './http-diagnostics';
import { maskedExecutors } from './masked-executors';
import { listModels } from './model-list';
import { namesNoModel, requestedTexts } from './model-routes';
import { withPaidAnswers } from './paid-answer-limit';
import { bearerAuthorizer } from './paid-token';
import {
  localIdentity,
  type PersonalIdentity,
  type PersonalMask,
} from './personal-data';
import { questionLine } from './question-line';
import { queuedRequest, scheduledExecutors } from './queued-cancellation';
import { routeVisibility } from './route-visibility';
import { secretMasks } from './secret-mask';

export type { ChatErrorClassifier, ChatErrorView } from './chat-errors';

export interface BuyerSessionAccess {
  welcome?: ReturnType<typeof import('./welcome-execution').welcomeAccess>;
  valid(): boolean;
  check(): Promise<boolean>;
  watch(controller: AbortController, dispatched: () => boolean): () => void;
}

type EndpointSettings = ChatSettings & { paidAnswers?: boolean };

const asksModels = (request: IncomingMessage) =>
  request.method === 'GET' &&
  isModelsRoute(request.url) &&
  request.headers.origin === undefined;
const asksTokenCount = (request: IncomingMessage) =>
  request.method === 'POST' &&
  isCountTokensRoute(request.url) &&
  request.headers.origin === undefined;
function visibleSettings(
  settings: EndpointSettings,
  keyId: string | undefined,
  apiKeys: BuyerApiKeys | undefined,
): EndpointSettings {
  const freeOnly = keyId !== undefined && (apiKeys?.freeOnly(keyId) ?? true);
  return {
    ...settings,
    freeOnlyCaller: freeOnly,
    routeVisible: routeVisibility(freeOnly, settings.paidAuto === true),
  };
}
// Anthropic's count_tokens, which Claude Code may call to size its context; an estimate, never a seller call.
async function countTokens(
  request: IncomingMessage,
  response: ServerResponse,
  requestMs: number,
  diagnostic: ReturnType<ReturnType<typeof httpDiagnostics>>,
) {
  diagnostic.input();
  try {
    const body = await readBody(request, AbortSignal.timeout(requestMs));
    replyJson(response, estimatedTokens(body));
    diagnostic.success();
  } catch (error) {
    diagnostic.failure(error);
    replyError(response, error, undefined, chatApi(CHAT_ROUTES.messages));
  }
}
// The executors with the request's stop sequences honored on what the client sees (see chat-stop.ts).
function stopping(scoped: ChatExecutors, stops: string[] | undefined) {
  if (!stops) return scoped;
  const { execute, stream } = scoped;
  return {
    execute: async (...args: Parameters<FreeChatExecutor>) =>
      stoppedResult(await execute(...args), stops),
    stream: stream && stoppingStream(stream, stops),
  };
}
async function chatInput(
  request: IncomingMessage,
  settings: EndpointSettings,
  streaming: boolean,
  api: ChatApi,
  signal: AbortSignal,
  selectedSellerAllowed: boolean,
) {
  const body = await readBody(request, signal);
  const named = selectedSellerAllowed || !namesNoModel(body);
  return withReread(
    named ? settings.catalogRoutes : undefined,
    () => requestedTexts(body),
    signal,
    async () =>
      routedInput(
        api,
        body,
        withPaidAnswers(
          await settingsFor(settings, body, signal),
          settings.paidAnswers === true && !selectedSellerAllowed,
        ),
        streaming,
        selectedSellerAllowed,
        request.headers[BUYER_API.EXPLICIT_FREE_HEADER] ===
          OFFER_PRICING_KINDS.FREE,
      ),
  );
}
async function serveChat(
  request: IncomingMessage,
  response: ServerResponse,
  settings: EndpointSettings,
  scoped: ReturnType<typeof scheduledExecutors>,
  mask: PersonalMask,
  api: ChatApi,
  requestMs: number,
  diagnostic: ReturnType<ReturnType<typeof httpDiagnostics>>,
  selectedSellerAllowed: boolean,
  classify?: ChatErrorClassifier,
  cancellation?: ReturnType<typeof queuedRequest>,
) {
  let format: ChatStreamFormat | undefined;
  const lifecycle = httpRequestLifecycle(
    response,
    requestMs,
    diagnostic,
    (cancel) =>
      expireChat(request, response, scoped, classify, api, format, cancel),
  );
  const controller = lifecycle.controller;
  const unwatch = scoped.watch(controller);
  scoped.clock(lifecycle);
  cancellation?.register(scoped.dispatch, controller);
  try {
    const { input, payload, route, model } = await chatInput(
      request,
      settings,
      scoped.stream !== undefined,
      api,
      controller.signal,
      selectedSellerAllowed,
    );
    if (
      route.openingIntent &&
      !(await desktopOpening(process.env).armed(route.openingIntent))
    )
      throw new FreeBuyerError(FREE_BUYER_CODES.INVALID);
    const run = stopping(maskedExecutors(scoped, mask), input.stop);
    const routed = {
      ...route,
      progress: lifecycle.progress,
      dispatch: scoped.dispatch,
    };
    diagnostic.executing();
    if (input.stream && run.stream) {
      format = streamFormat(api, model, request);
      await executeFreeSse(
        run.stream,
        payload,
        controller.signal,
        response,
        format,
        routed,
      );
      diagnostic.responding();
      diagnostic.success();
      return;
    }
    const result = await run.execute(
      payload,
      controller.signal,
      undefined,
      routed,
    );
    diagnostic.responding();
    if (!controller.signal.aborted) {
      replyJson(response, api.completion(model, shownResult(result, routed)));
      diagnostic.success();
    }
  } catch (error) {
    diagnostic.failure(error);
    replyError(response, error, classify, api, format, scoped.dispatch);
  } finally {
    unwatch?.();
    lifecycle.close();
  }
}
export function freeBuyerHandler(
  execute: FreeChatExecutor,
  settings: EndpointSettings,
  requestMs: number = FREE_BUYER.requestMs,
  stream?: FreeChatStreamExecutor,
  classify?: ChatErrorClassifier,
  authorize?: (request: IncomingMessage) => boolean,
  desktopPolicy?: BuyerApiPolicy,
  apiKeys?: BuyerApiKeys,
  diagnostics?: DiagnosticSink,
  desktopPorts: Parameters<typeof createDesktopApi>[2] = {},
  masks = secretMasks(localIdentity()),
  onRequestTiming?: (timing: DiagnosticTiming) => void,
  session?: BuyerSessionAccess,
) {
  const desktop = createDesktopApi(desktopPolicy, !!authorize, desktopPorts);
  const accept = buyerApiCaller(authorize, apiKeys, desktopPolicy, session);
  const observe = httpDiagnostics(diagnostics, onRequestTiming);
  const line = questionLine(settings.parallel ?? BUYER_LIMITS.maxConcurrent);
  return async (request: IncomingMessage, response: ServerResponse) => {
    const diagnostic = observe();
    const caller = await accept(request, response);
    if (!caller) {
      if (response.statusCode >= HTTP_STATUS.badRequest) diagnostic.refused();
      return;
    }
    if (await desktop.handled(request, response, caller.owner)) {
      if (response.statusCode >= HTTP_STATUS.badRequest) diagnostic.refused();
      return;
    }
    const visible = visibleSettings(settings, caller.keyId, apiKeys);
    if (asksModels(request)) return listModels(response, visible);
    if (asksTokenCount(request))
      return countTokens(request, response, requestMs, diagnostic);
    const place = line.of(caller.keyId);
    const admission = admitChat(
      request,
      response,
      desktop,
      !!authorize && !!settings.sellerChoice && caller.owner,
      place.full(),
    );
    if (!admission) {
      if (response.statusCode >= HTTP_STATUS.badRequest) diagnostic.refused();
      return;
    }
    const { api, selectedSellerAllowed, cancellation } = admission;
    diagnostic.input();
    const leave = place.hold();
    try {
      await serveChat(
        request,
        response,
        visible,
        scheduledExecutors(
          place.schedule,
          buyerApiKeyExecutors(apiKeys, caller.keyId, execute, stream),
          session,
        ),
        masks(caller.keyId),
        api,
        requestMs,
        diagnostic,
        selectedSellerAllowed,
        classify,
        cancellation,
      );
    } finally {
      cancellation?.close();
      leave();
    }
  };
}
export async function startFreeBuyerHttp(
  execute: FreeChatExecutor,
  settings: EndpointSettings,
  options: {
    port?: number;
    requestMs?: number;
    stream?: FreeChatStreamExecutor;
    classify?: ChatErrorClassifier;
    apiKeys?: BuyerApiKeys;
    diagnostics?: DiagnosticSink;
    identity?: PersonalIdentity;
    hiddenValues?: readonly string[];
    sessionAccess?: BuyerSessionAccess;
    onRequestTiming?: (timing: DiagnosticTiming) => void;
  } & BuyerDesktopOptions = {},
) {
  let inflight = 0;
  let paused = false;
  const handle = freeBuyerHandler(
    execute,
    settings,
    options.requestMs,
    options.stream,
    options.classify,
    options.token === undefined ? undefined : bearerAuthorizer(options.token),
    desktopApiPolicy(options, settings),
    options.apiKeys,
    options.diagnostics,
    options,
    secretMasks(options.identity ?? localIdentity(), options.hiddenValues),
    options.onRequestTiming,
    options.sessionAccess,
  );
  const server = createServer(
    {
      maxHeaderSize: FREE_BUYER.headers,
      headersTimeout: FREE_BUYER.headerMs,
      requestTimeout: FREE_BUYER.requestMs,
    },
    async (request, response) => {
      if (answerBuyerChallenge(options.token, request, response)) return;
      if (paused) {
        response.writeHead(HTTP_STATUS.serviceUnavailable).end();
        return;
      }
      const work = request.url !== BUYER_API.BALANCE_PATH;
      if (work) inflight++;
      try {
        const handling = () => handle(request, response);
        await runWithRequestTimer(createRequestTimer(), handling);
      } finally {
        if (work) inflight--;
      }
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? PORTS.buyerProxy, LOCALHOST, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new FreeBuyerError(FREE_BUYER_CODES.INTERNAL);
  return {
    url: `http://${LOCALHOST}:${address.port}${ROUTES.inference}`,
    pauseWhenIdle() {
      if (inflight) return false;
      paused = true;
      return true;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
