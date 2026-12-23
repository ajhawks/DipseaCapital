/**
 * The Silexx API contract as far as the "Cboe Silexx API User Docs [25.4]" PDF
 * settles it (S5.2a). Every name the adapter puts on the wire comes from here,
 * and the contract tests check requests against these lists.
 *
 * Where the PDF is silent, the value is marked ASSUMPTION with the page that
 * came closest. Certification access (D1/S5.2) must confirm each one before the
 * adapter is unlocked. Page numbers refer to the 18-page PDF.
 */

// ── Hosts (p9) ────────────────────────────────────────────────────────────────

/** Certification hosts: a sandbox with separate credentials (p3, p9). */
export const CERTIFICATION_HOSTS = ['c-gw-api-ch-cboe.silexx.com', 'c-gw-api-ny-cboe.silexx.com'] as const;
/** Production hosts. Refused unless live mode is explicitly unlocked. */
export const PRODUCTION_HOSTS = ['gw-api-ch-cboe.silexx.com', 'gw-api-ny-cboe.silexx.com'] as const;
/** REST base path on every host (p9). */
export const REST_BASE_PATH = '/api/v1';

// ── REST endpoints ────────────────────────────────────────────────────────────

export const PATHS = {
  /** Documented (p10): "REST Login Process … /application/login". */
  login: '/application/login',
  /**
   * ASSUMPTION. The PDF documents `OrderService/CreateOrder` (p12, p14) and says
   * REST messages are identical to gRPC (p17) but gives no REST path for it.
   */
  createOrder: '/orders/create',
  /**
   * ASSUMPTION. `ListOrders` is named on p7 ("Tracing Order IDs through the
   * ListOrders response") with no request shape or REST path.
   */
  listOrders: '/orders/list',
} as const;

/** The "service" each path counts against for the 200 calls/min limit (p18). */
export const SERVICE_OF_PATH: Record<(typeof PATHS)[keyof typeof PATHS], 'Application' | 'Orders'> = {
  [PATHS.login]: 'Application',
  [PATHS.createOrder]: 'Orders',
  [PATHS.listOrders]: 'Orders',
};

/** p18: every service allows 200 calls per rolling minute. */
export const RATE_LIMIT_PER_MINUTE = 200;

/** p10: a login token is valid for one hour. */
export const TOKEN_LIFETIME_MS = 60 * 60_000;

// ── Login (p10) ───────────────────────────────────────────────────────────────

/** Exact login body from p10. `domain` is "a fixed value specific to the Silexx platform". */
export interface LoginRequest {
  application_name: string;
  application_version: string;
  domain: 'silexx';
  password: string;
  username: string;
}
export const LOGIN_FIELDS = ['application_name', 'application_version', 'domain', 'password', 'username'] as const;
export const LOGIN_DOMAIN = 'silexx';

/**
 * ASSUMPTION: the login response carries the token in `token`. p6 only shows
 * that it contains the user `id` (720). The header the token goes in is also
 * undocumented; we assume `Authorization: Bearer <token>`.
 */
export const LOGIN_TOKEN_FIELD = 'token';

// ── CreateOrder (p11–p15) ─────────────────────────────────────────────────────

/** p4: the four supported order types. */
export const ORD_TYPES = ['ORD_TYPE_MARKET', 'ORD_TYPE_LIMIT', 'ORD_TYPE_STOP', 'ORD_TYPE_STOP_LIMIT'] as const;
/** p12–p13. SIDE_SELL_SHORT exists but this app never sends it. */
export const SIDES = ['SIDE_BUY', 'SIDE_SELL', 'SIDE_SELL_SHORT'] as const;
/** p12–p15 show only TIF_DAY. */
export const TIFS_DOCUMENTED = ['TIF_DAY'] as const;
/**
 * ASSUMPTION, not sent: p12 mentions "Good Till Canceled" in prose without an
 * enum value. GTC/IOC/FOK drafts are refused until certification confirms these.
 */
export const TIFS_ASSUMED_UNSENT = ['TIF_GTC', 'TIF_IOC', 'TIF_FOK'] as const;
/** p12–p15. */
export const POSITION_EFFECTS = ['POSITION_EFFECT_OPEN', 'POSITION_EFFECT_AUTO'] as const;
/** p12–p15. */
export const PRICE_TYPES = ['PRICE_TYPE_PER_UNIT'] as const;

/** The only route this app ever sends: holds the order in Silexx unrouted (p14). */
export const STAGE_ROUTE = 'STAGE';
/** "Executed elsewhere" (p5, p13). Never sent. */
export const MANUAL_ROUTE = 'MANUAL';
/** Turns a CreateOrder into a child that routes a staged order (p15). Never sent. */
export const PARENT_ORDER_FIELD = 'parent_ord_id';

export interface PriceValue {
  value: number;
}

/** A CreateOrder body as this app builds it. Field names from p12 and p14. */
export interface CreateOrderRequest {
  account_id: number;
  ord_type: (typeof ORD_TYPES)[number];
  position_effect: (typeof POSITION_EFFECTS)[number];
  /** Limit price; omitted for market and stop orders (p12: "for Limit or Stop Limit orders"). */
  price?: PriceValue;
  /**
   * Stop price. ASSUMPTION on the name: p12 lists "Aux Price: the stop price for
   * Stop or Stop Limit orders" but no example shows the JSON key. We assume
   * `aux_price`, shaped like `price`.
   */
  aux_price?: PriceValue;
  price_type: (typeof PRICE_TYPES)[number];
  qty: number;
  route: typeof STAGE_ROUTE;
  side: 'SIDE_BUY' | 'SIDE_SELL';
  symbol: { value: string };
  tif: (typeof TIFS_DOCUMENTED)[number];
}

/** Every key a CreateOrder body may contain. Anything else is refused before sending. */
export const CREATE_ORDER_FIELDS = [
  'account_id', 'ord_type', 'position_effect', 'price', 'aux_price', 'price_type', 'qty', 'route', 'side', 'symbol', 'tif',
] as const;
export const CREATE_ORDER_REQUIRED = ['account_id', 'ord_type', 'position_effect', 'price_type', 'qty', 'route', 'side', 'symbol', 'tif'] as const;

/**
 * p14: "A successful order submission will return a cur_ord_id"; p7: `id` is
 * "returned when submitting a new order". We accept either, preferring cur_ord_id.
 */
export interface CreateOrderResponse {
  cur_ord_id?: string;
  id?: string;
}

// ── ListOrders (p7) ───────────────────────────────────────────────────────────

/** ASSUMPTION: filter shaped like SearchOrderHistory's `account_ids` (p16). */
export interface ListOrdersRequest {
  account_ids: number[];
}

/**
 * ASSUMPTION on the envelope (`orders`) and on `status`, `cum_qty`. The ID
 * fields (`cur_ord_id`, `id`, `perm_ord_id`, `parent_ord_id`) are from p7; the
 * order fields are assumed to echo the CreateOrder names (p3: "message
 * structures are mostly identical").
 */
export interface ListedOrder {
  cur_ord_id?: string;
  id?: string;
  perm_ord_id?: string;
  parent_ord_id?: string;
  account_id?: number;
  ord_type?: string;
  side?: string;
  qty?: number;
  price?: PriceValue;
  aux_price?: PriceValue;
  tif?: string;
  route?: string;
  symbol?: { value?: string };
  status?: string;
  cum_qty?: number;
}
export interface ListOrdersResponse {
  orders?: ListedOrder[];
}

/**
 * ASSUMPTION: the status value(s) of an order that is staged and not routed.
 * The PDF names no status enum. Any other status, or none, is treated as "not
 * proven unrouted", which R-VERIFY classifies as a safety violation.
 */
export const STAGED_STATUSES = ['ORD_STATUS_STAGED'] as const;
