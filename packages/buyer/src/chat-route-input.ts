// Parse the authenticated chat request before asking any seller for a quote.
import { isOpeningIntent } from '@gyblos/node/desktop-opening';
import { BUYER_API, parseBuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import type { ModelSelection } from '@gyblos/protocol/control-types';

import type { CatalogRoutes } from './catalog-routes';
import type { ChatApi } from './chat-api';
import { withoutStop } from './chat-stop';
import { FREE_BUYER_CODES, OPENROUTER } from './constants';
import { FreeBuyerError } from './free-chat';
import type { RouteContext } from './free-context';
import {
  endpointRoutes,
  namesNoModel,
  requestedModel,
  unknownModelError,
  type ModelRoute,
} from './model-routes';
import type { RouteVisible } from './route-visibility';

function routesForBody(
  settings: ChatSettings,
  body: unknown,
): readonly ModelRoute[] {
  const routes = endpointRoutes(settings);
  if (settings.catalogRoutes && namesNoModel(body))
    throw unknownModelError(routes);
  return routes;
}

export interface ChatSettings {
  selection: ModelSelection;
  maxTokens: number;
  sellerChoice?: boolean;
  parallel?: number;
  paidAuto?: true;
  tools?: boolean;
  // The models served by name; absent, `selection` is the one model.
  models?: readonly ModelRoute[];
  // The context every eligible seller of a route accepts, from verified catalogs; undefined if unknown.
  contextTokens?: RouteContext<ModelRoute>;
  catalogRoutes?: CatalogRoutes;
  routeVisible?: RouteVisible;
  freeOnlyCaller?: boolean;
}
function parseDesktopMode(
  body: unknown,
  settings: ChatSettings,
  selectedSellerAllowed: boolean,
) {
  let auto = false;
  let openingIntent: string | undefined;
  let confirmation: { replacementConfirmed?: true } = {};
  if (body && typeof body === 'object' && BUYER_API.AUTO_FIELD in body) {
    const fields: Record<string, unknown> = Object.fromEntries(
      Object.entries(body),
    );
    const {
      [BUYER_API.AUTO_FIELD]: mode,
      [BUYER_API.OPENING_INTENT_FIELD]: intent,
      [BUYER_API.REPLACEMENT_CONFIRMED_FIELD]: confirmed,
      ...rest
    } = fields;
    if (
      !selectedSellerAllowed ||
      !settings.paidAuto ||
      mode !== true ||
      BUYER_API.FREE_ONLY_FIELD in rest ||
      BUYER_API.SELLER_CHOICE_FIELD in rest ||
      (intent !== undefined && !isOpeningIntent(intent))
    )
      throw new FreeBuyerError(FREE_BUYER_CODES.INVALID);
    confirmation = replacementConfirmation(confirmed, intent);
    if (typeof intent === 'string') openingIntent = intent;
    auto = true;
    body = rest;
  }
  let freeOnly = false;
  if (body && typeof body === 'object' && BUYER_API.FREE_ONLY_FIELD in body) {
    freeOnly = true;
    if (
      !selectedSellerAllowed ||
      body[BUYER_API.FREE_ONLY_FIELD] !== true ||
      BUYER_API.SELLER_CHOICE_FIELD in body
    )
      throw new FreeBuyerError(FREE_BUYER_CODES.INVALID);
    const { [BUYER_API.FREE_ONLY_FIELD]: _free, ...rest } = body;
    body = rest;
  }
  return { body, auto, freeOnly, openingIntent, confirmation };
}
function replacementConfirmation(
  confirmed: unknown,
  intent: unknown,
): { replacementConfirmed?: true } {
  if (confirmed === undefined) return {};
  if (confirmed !== true || intent === undefined)
    throw new FreeBuyerError(FREE_BUYER_CODES.INVALID);
  return { replacementConfirmed: true };
}
function sellerChoiceInput(
  api: ChatApi,
  body: unknown,
  settings: ChatSettings,
  streaming: boolean,
  selectedSellerAllowed: boolean,
  welcomeOnly: boolean,
  sellerWait?: (waiting: boolean) => void,
) {
  if (
    !body ||
    typeof body !== 'object' ||
    !(BUYER_API.SELLER_CHOICE_FIELD in body) ||
    !selectedSellerAllowed
  )
    throw new FreeBuyerError(FREE_BUYER_CODES.INVALID);
  const { [BUYER_API.SELLER_CHOICE_FIELD]: value, ...choiceBody } = body;
  const fields: Record<string, unknown> = choiceBody;
  const {
    [BUYER_API.OPENING_INTENT_FIELD]: intent,
    [BUYER_API.REPLACEMENT_CONFIRMED_FIELD]: confirmed,
    ...rest
  } = fields;
  if (intent !== undefined && !isOpeningIntent(intent))
    throw new FreeBuyerError(FREE_BUYER_CODES.INVALID);
  const sellerChoice = parseBuyerSellerChoice(value, Date.now());
  const { modelId, variant, quantization } = sellerChoice;
  const selection = { modelId, variant, quantization };
  const route = {
    selection,
    maxTokens: Math.min(settings.maxTokens, sellerChoice.contextTokens),
    sellerChoice,
    ...(welcomeOnly && { welcomeOnly }),
    ...(sellerWait && { sellerWait }),
    ...(intent && { openingIntent: intent }),
    ...replacementConfirmation(confirmed, intent),
  };
  const input = api.parse(
    rest,
    selection,
    route.maxTokens,
    streaming,
    settings.tools ?? false,
  );
  const { stream: _stream, ...payload } = input;
  return { input, payload: withoutStop(payload), route, model: modelId };
}
// The model a request names (or the first of its OpenRouter fallbacks that this endpoint serves), and its
// input parsed against that model's route. The answer echoes the name that matched. The fallback list and
// the buyer's own stop sequences are not part of what a seller receives.
export function routedInput(
  api: ChatApi,
  body: unknown,
  settings: ChatSettings,
  streaming: boolean,
  selectedSellerAllowed: boolean,
  explicitFree = false,
  sellerWait?: (waiting: boolean) => void,
) {
  const welcome = welcomeInput(body, selectedSellerAllowed);
  const mode = parseDesktopMode(welcome.body, settings, selectedSellerAllowed);
  body = mode.body;
  const { auto, freeOnly, openingIntent, confirmation } = mode;
  if (body && typeof body === 'object' && BUYER_API.SELLER_CHOICE_FIELD in body)
    return sellerChoiceInput(
      api,
      body,
      settings,
      streaming,
      selectedSellerAllowed,
      welcome.only,
      sellerWait,
    );
  if (selectedSellerAllowed && !freeOnly && !auto)
    throw new FreeBuyerError(FREE_BUYER_CODES.INVALID);
  const { route, name } = requestedModel(
    routesForBody(settings, body),
    body,
    !!settings.models?.length,
  );
  const model = name ?? route.id;
  let request = body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const { [OPENROUTER.fallbackField]: _fallbacks, ...rest } = body as Record<
      string,
      unknown
    >;
    request = name === undefined ? rest : { ...rest, model: name };
  }
  const input = api.parse(
    request,
    { ...route.selection, modelId: model },
    route.maxTokens,
    streaming,
    settings.tools ?? false,
  );
  const { stream: _stream, ...rest } = input; // all but the stream flag
  return {
    input,
    payload: withoutStop(rest),
    route: {
      ...route,
      ...(welcome.only && { welcomeOnly: true }),
      ...(sellerWait && { sellerWait }),
      ...(freeOnly && { freeOnly: true, explicitFree }),
      ...(openingIntent && { openingIntent }),
      ...confirmation,
    },
    model,
  };
}

function welcomeInput(body: unknown, allowed: boolean) {
  if (
    !body ||
    typeof body !== 'object' ||
    !(BUYER_API.WELCOME_ONLY_FIELD in body)
  )
    return { body, only: false };
  const { [BUYER_API.WELCOME_ONLY_FIELD]: only, ...rest } = body;
  if (
    !allowed ||
    only !== true ||
    BUYER_API.OPENING_INTENT_FIELD in rest ||
    BUYER_API.FREE_ONLY_FIELD in rest
  )
    throw new FreeBuyerError(FREE_BUYER_CODES.INVALID);
  return { body: rest, only: true };
}
