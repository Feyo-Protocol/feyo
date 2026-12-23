"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PanelBoundary } from "@/components/reliability/PanelBoundary";
import { StatusLink } from "@/components/reliability/StatusLink";
import { AssetDomainCheck } from "@/components/payment/AssetDomainCheck";
import { WalletConnection } from "@/components/wallet/WalletConnection";
import {
  appendOpenOffersPage,
  fetchAccountOpenOffers,
  fetchOrderBookAgainstXlm,
  type AssetOrderBook,
  type MarketAsset,
  type OpenOffersList,
} from "@/lib/stellar/asset-market";
import { readIssuerDetails, searchTestnetAssets, type LedgerAsset } from "@/lib/stellar/asset-search";
import { FreighterAdapter } from "@/wallet/freighter-adapter";
import type { WalletState } from "@/wallet/types";

function flag(value: boolean | null) {
  return value === null ? "Unavailable" : value ? "Yes" : "No";
}

function formatMarketAssetLabel(asset: MarketAsset): string {
  return asset.type === "native" ? "XLM (native)" : asset.code;
}

function AssetDetails({ asset, onSelectOrderBook }: { asset: LedgerAsset; onSelectOrderBook: (code: string, issuer: string) => void }) {
  const [details, setDetails] = useState<Awaited<ReturnType<typeof readIssuerDetails>>>();
  useEffect(() => {
    const controller = new AbortController();
    void readIssuerDetails(asset.issuer, controller.signal).then((value) => {
      if (!controller.signal.aborted) setDetails(value);
    });
    return () => controller.abort();
  }, [asset.issuer]);
  return <article className="workspace-card">
    <h3>{asset.code}</h3>
    <p style={{ overflowWrap: "anywhere" }}><code>{asset.issuer}</code></p>
    <dl>
      <dt>Accounts with trustlines</dt><dd>{asset.accounts ?? "Unavailable"}</dd>
      <dt>Issuer approval required</dt><dd>{flag(asset.approvalRequired)}</dd>
      <dt>Issuer can freeze balances</dt><dd>{flag(asset.canFreeze)}</dd>
      <dt>Issuer flags are immutable</dt><dd>{flag(asset.immutableFlags)}</dd>
      <dt>Issuer home domain</dt><dd>{details ? details.domain ?? "Unavailable" : "Loading…"}</dd>
      <dt>Earliest transaction Horizon reports</dt><dd>{details ? details.firstTransaction ?? "Unavailable" : "Loading…"}</dd>
      <dt>Ability to issue more</dt><dd>{details ? details.issuance ?? "Unavailable" : "Loading…"}</dd>
    </dl>
    <AssetDomainCheck code={asset.code} issuer={asset.issuer} />
    <div className="sent-request-actions">
      {asset.code.toUpperCase() !== "XLM" && (
        <button type="button" className="refresh-button" onClick={() => onSelectOrderBook(asset.code, asset.issuer)}>
          View XLM order book
        </button>
      )}
      {asset.code.toUpperCase() !== "XLM" && (
        <Link href={{ pathname: "/app/requests", query: { code: asset.code, issuer: asset.issuer } }}>Create a payment request for this asset</Link>
      )}
    </div>
  </article>;
}

export default function AssetDirectory() {
  const [query, setQuery] = useState({ code: "", issuer: "" });
  const [searched, setSearched] = useState<typeof query>();
  const [assets, setAssets] = useState<LedgerAsset[]>([]);
  const [next, setNext] = useState<string>();
  const [notice, setNotice] = useState("");
  const [readFailed, setReadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const request = useRef<AbortController | null>(null);

  // Order book against XLM state
  const [bookCode, setBookCode] = useState("");
  const [bookIssuer, setBookIssuer] = useState("");
  const [reversePair, setReversePair] = useState(false);
  const [orderBook, setOrderBook] = useState<AssetOrderBook | null>(null);
  const [bookBusy, setBookBusy] = useState(false);
  const [bookError, setBookError] = useState("");
  const bookRequest = useRef<AbortController | null>(null);

  // Connected account open offers state
  const [adapter] = useState(() => new FreighterAdapter());
  const [wallet, setWallet] = useState<WalletState>(adapter.getState());
  const [offersState, setOffersState] = useState<{ account: string; list: OpenOffersList } | null>(null);
  const [offersBusy, setOffersBusy] = useState(false);
  const [offersError, setOffersError] = useState("");
  const offersRequest = useRef<AbortController | null>(null);
  const account = wallet.status === "connected" ? wallet.account?.address : undefined;

  useEffect(() => () => {
    request.current?.abort();
    bookRequest.current?.abort();
    offersRequest.current?.abort();
  }, []);

  async function load(search: typeof query, cursor?: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice("");
    setReadFailed(false);
    if (!cursor) {
      setSearched(search);
      setAssets([]);
      setNext(undefined);
      setSelected([]);
    }
    const result = await searchTestnetAssets(search.code, search.issuer || undefined, cursor, controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    if (!result.ok) { setNotice(result.message); setReadFailed(/Horizon|unavailable/.test(result.message)); return; }
    setAssets((previous) => [...new Map([...previous, ...result.assets].map(asset => [asset.issuer, asset])).values()]);
    setNext(result.next);
    if (!cursor && result.assets.length === 0) setNotice("No Testnet assets match this search.");
  }

  async function loadOrderBook(code: string, issuer: string, reverse = reversePair) {
    bookRequest.current?.abort();
    const controller = new AbortController();
    bookRequest.current = controller;
    setBookBusy(true);
    setBookError("");
    setOrderBook(null);
    const result = await fetchOrderBookAgainstXlm(code, issuer, { reversePair: reverse, signal: controller.signal });
    if (bookRequest.current !== controller || controller.signal.aborted) return;
    setBookBusy(false);
    if (!result.ok) {
      setBookError(result.error.message);
      return;
    }
    setOrderBook(result.value);
  }

  function handleSelectOrderBook(code: string, issuer: string) {
    setBookCode(code);
    setBookIssuer(issuer);
    void loadOrderBook(code, issuer, reversePair);
    document.getElementById("order-book")?.scrollIntoView();
  }

  useEffect(() => {
    offersRequest.current?.abort();
    if (!account) {
      queueMicrotask(() => {
        setOffersState(null);
        setOffersBusy(false);
        setOffersError("");
      });
      return;
    }
    const controller = new AbortController();
    offersRequest.current = controller;
    queueMicrotask(() => {
      if (offersRequest.current === controller) {
        setOffersState(null);
        setOffersBusy(true);
        setOffersError("");
      }
    });
    void fetchAccountOpenOffers(account, { signal: controller.signal }).then((result) => {
      if (offersRequest.current !== controller || controller.signal.aborted) return;
      setOffersBusy(false);
      if (!result.ok) {
        setOffersError(result.error.message);
        return;
      }
      setOffersState({ account, list: appendOpenOffersPage(null, result.value) });
    });
    return () => controller.abort();
  }, [account]);

  async function loadOffers(cursor?: string) {
    if (!account) return;
    offersRequest.current?.abort();
    const controller = new AbortController();
    offersRequest.current = controller;
    const requestedAccount = account;
    setOffersBusy(true);
    setOffersError("");
    const result = await fetchAccountOpenOffers(requestedAccount, { cursor, signal: controller.signal });
    if (offersRequest.current !== controller || controller.signal.aborted) return;
    setOffersBusy(false);
    if (!result.ok) {
      setOffersError(result.error.message);
      return;
    }
    setOffersState((prev) => ({
      account: requestedAccount,
      list: appendOpenOffersPage(cursor && prev?.account === requestedAccount ? prev.list : null, result.value),
    }));
  }

  const visibleOffers = offersState && offersState.account === account ? offersState.list : null;

  return <main className="workspace-shell">
    <header className="workspace-nav">
      <Link className="workspace-brand" href="/">feyo</Link>
      <nav aria-label="Assets navigation">
        <Link href="/app">Payment workspace</Link>
        <a href="#order-book">Order book</a>
        <a href="#my-offers">My open offers</a>
      </nav>
      <span className="network-pill">Stellar Testnet</span>
    </header>
    <section className="workspace-card market-card">
      <h1>Explore Testnet assets</h1>
      <p>Look up an exact code and compare issuers. Results follow Horizon’s ascending asset order. A matching code or domain does not establish trust.</p>
      <form className="draft-form" onSubmit={(event) => {
        event.preventDefault();
        void load({ code: query.code.trim(), issuer: query.issuer.trim() });
      }}>
        <label htmlFor="asset-search-code">Exact asset code</label>
        <input id="asset-search-code" value={query.code} onChange={(event) => setQuery({ ...query, code: event.target.value })} />
        <label htmlFor="asset-search-issuer">Issuer G-address (optional)</label>
        <input id="asset-search-issuer" value={query.issuer} onChange={(event) => setQuery({ ...query, issuer: event.target.value })} />
        <button type="submit" className="refresh-button">Search Testnet assets</button>
      </form>
      <p role="status">{busy ? "Searching Testnet Horizon…" : notice || (searched && assets.length > 0
        ? `${next ? "At least " : ""}${assets.length} ${assets.length === 1 ? "issuer" : "issuers"} for ${searched.code}${searched.issuer ? " matching the issuer filter" : ""}.` : "")}</p>
      {readFailed && <StatusLink />}
      {assets.length > 0 && <ul>{assets.map(asset => <li key={asset.issuer}>
        <label style={{ overflowWrap: "anywhere" }}>
          <input type="checkbox" checked={selected.includes(asset.issuer)}
            disabled={selected.length === 3 && !selected.includes(asset.issuer)}
            onChange={event => setSelected(previous => event.target.checked
              ? [...previous, asset.issuer] : previous.filter(value => value !== asset.issuer))} />
          {asset.code} <code>{asset.issuer}</code> · {asset.accounts ?? "Unavailable"} accounts · Can freeze: {flag(asset.canFreeze)}
        </label>
      </li>)}</ul>}
      {next && searched && <button type="button" className="refresh-button" disabled={busy} onClick={() => void load(searched, next)}>Load more issuers</button>}
    </section>

    {selected.length > 0 && <section className="market-card" aria-label="Selected issuer details">
      <h2>{selected.length === 1 ? "Issuer details" : "Compare issuers"}</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(17rem, 100%), 1fr))", gap: "1rem" }}>
        {assets.filter(asset => selected.includes(asset.issuer)).map(asset => (
          <PanelBoundary key={asset.issuer} title="Issuer details">
            <AssetDetails asset={asset} onSelectOrderBook={handleSelectOrderBook} />
          </PanelBoundary>
        ))}
      </div>
    </section>}

    <PanelBoundary title="Asset order book">
      <section className="workspace-card market-card" id="order-book" aria-labelledby="order-book-title">
        <h2 id="order-book-title">Order book against XLM</h2>
        <p>Read-only offers from Testnet Horizon’s <code>/order_book</code>. Prices and totals use Horizon’s exact fraction (<code>price_r</code>), not the rounded decimal. Testnet prices mean nothing in the real world; Feyo gives no trading or financial advice.</p>
        <form className="draft-form" noValidate onSubmit={(event) => {
          event.preventDefault();
          void loadOrderBook(bookCode, bookIssuer, reversePair);
        }}>
          <label htmlFor="order-book-code">Order book asset code</label>
          <input id="order-book-code" autoComplete="off" spellCheck={false} placeholder="USDC" maxLength={12} value={bookCode} onChange={(e) => setBookCode(e.target.value)} />
          <label htmlFor="order-book-issuer">Order book issuer G-address</label>
          <input id="order-book-issuer" autoComplete="off" spellCheck={false} placeholder="G…" value={bookIssuer} onChange={(e) => setBookIssuer(e.target.value)} />
          <label htmlFor="order-book-pair">Pair orientation</label>
          <select id="order-book-pair" value={reversePair ? "reversed" : "normal"} onChange={(e) => setReversePair(e.target.value === "reversed")}>
            <option value="normal">Asset / XLM (normal Horizon pair)</option>
            <option value="reversed">XLM / Asset (reversed Horizon pair)</option>
          </select>
          <button type="submit" className="refresh-button" disabled={bookBusy}>
            {bookBusy ? "Loading order book…" : "Load XLM order book"}
          </button>
        </form>

        {bookError && (
          <div role="alert" className="market-notice">
            <p className="field-error">{bookError}</p>
            <StatusLink />
          </div>
        )}

        {orderBook && (
          <div className="order-book-results" data-testid="order-book-results">
            <p>
              Pair: <strong>{orderBook.asset.code}</strong> against <strong>XLM</strong> · Issuer: <code>{orderBook.asset.issuer}</code>
              {orderBook.reversedPair ? " · Loaded from reversed Horizon pair" : ""}
            </p>
            {orderBook.buyOffers.length === 0 && orderBook.sellOffers.length === 0 ? (
              <p className="field-help" data-testid="order-book-empty">There are no open offers in this Testnet order book.</p>
            ) : (
              <div className="order-book-sides">
                <div className="order-book-side" data-testid="order-book-buy-side">
                  <h3>Buy offers — buyers offering XLM to buy {orderBook.asset.code}</h3>
                  {orderBook.buyOffers.length === 0 ? (
                    <p className="field-help">No open buy offers for {orderBook.asset.code}.</p>
                  ) : (
                    <div className="table-scroll">
                      <table>
                        <caption>Buy {orderBook.asset.code} with XLM</caption>
                        <thead>
                          <tr>
                            <th scope="col">Price (XLM per 1 {orderBook.asset.code})</th>
                            <th scope="col">Exact fraction</th>
                            <th scope="col">{orderBook.asset.code} wanted</th>
                            <th scope="col">XLM offered</th>
                          </tr>
                        </thead>
                        <tbody>
                          {orderBook.buyOffers.map((level, index) => (
                            <tr key={index}>
                              <td>{level.pricePerAssetXlm}{level.priceExact ? "" : " (rounded)"}</td>
                              <td><code>{level.priceFraction.n.toString()}/{level.priceFraction.d.toString()}</code></td>
                              <td>{level.assetAmount}{level.assetAmountExact ? "" : " (rounded)"} {orderBook.asset.code}</td>
                              <td>{level.xlmAmount}{level.xlmAmountExact ? "" : " (rounded)"} XLM</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="order-book-side" data-testid="order-book-sell-side">
                  <h3>Sell offers — sellers offering {orderBook.asset.code} for XLM</h3>
                  {orderBook.sellOffers.length === 0 ? (
                    <p className="field-help">No open sell offers for {orderBook.asset.code}.</p>
                  ) : (
                    <div className="table-scroll">
                      <table>
                        <caption>Sell {orderBook.asset.code} for XLM</caption>
                        <thead>
                          <tr>
                            <th scope="col">Price (XLM per 1 {orderBook.asset.code})</th>
                            <th scope="col">Exact fraction</th>
                            <th scope="col">{orderBook.asset.code} offered</th>
                            <th scope="col">XLM asked</th>
                          </tr>
                        </thead>
                        <tbody>
                          {orderBook.sellOffers.map((level, index) => (
                            <tr key={index}>
                              <td>{level.pricePerAssetXlm}{level.priceExact ? "" : " (rounded)"}</td>
                              <td><code>{level.priceFraction.n.toString()}/{level.priceFraction.d.toString()}</code></td>
                              <td>{level.assetAmount}{level.assetAmountExact ? "" : " (rounded)"} {orderBook.asset.code}</td>
                              <td>{level.xlmAmount}{level.xlmAmountExact ? "" : " (rounded)"} XLM</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
            <p className="field-help">Testnet prices mean nothing in the real world. This is read-only ledger data, not financial or trading advice.</p>
          </div>
        )}
      </section>
    </PanelBoundary>

    <PanelBoundary title="My open offers">
      <section className="workspace-card market-card" id="my-offers" aria-labelledby="my-offers-title">
        <h2 id="my-offers-title">My open offers</h2>
        <p>Read-only list of open offers on your connected Testnet account, including the balance each offer locks. Creating or cancelling offers is outside this view. Testnet prices have no real-world value.</p>
        <WalletConnection adapter={adapter} onStateChange={setWallet} />

        {account && (
          <div className="my-offers-body" data-testid="my-offers-panel">
            <div className="sent-request-actions">
              <button type="button" className="refresh-button" disabled={offersBusy} onClick={() => void loadOffers()}>
                {offersBusy ? "Loading offers…" : "Refresh offers"}
              </button>
            </div>

            {offersError && (
              <div role="alert" className="market-notice">
                <p className="field-error">{offersError}</p>
                <StatusLink />
              </div>
            )}

            {visibleOffers && !offersError && visibleOffers.offers.length === 0 && !offersBusy && (
              <p className="field-help" data-testid="my-offers-empty">This Testnet account has no open offers.</p>
            )}

            {visibleOffers && visibleOffers.offers.length > 0 && (
              <ol className="sent-requests-list">
                {visibleOffers.offers.map((offer) => (
                  <li key={offer.id} className="sent-request-item" data-testid="open-offer-item">
                    <div className="sent-request-head">
                      <h3>
                        Selling {offer.amountLeft} {formatMarketAssetLabel(offer.selling)} to buy {offer.expectedBuyingAmount}{offer.expectedBuyingExact ? "" : " (approx.)"} {formatMarketAssetLabel(offer.buying)}
                      </h3>
                      <span className="sent-request-badge open">Offer #{offer.id}</span>
                    </div>
                    <dl className="sent-request-details">
                      <div>
                        <dt>You are selling</dt>
                        <dd>
                          {offer.amountLeft} {offer.selling.code}
                          {offer.selling.type === "issued" && <> · issuer <code>{offer.selling.issuer}</code></>}
                        </dd>
                      </div>
                      <div>
                        <dt>To buy</dt>
                        <dd>
                          {offer.expectedBuyingAmount}{offer.expectedBuyingExact ? "" : " (rounded from fraction)"} {offer.buying.code}
                          {offer.buying.type === "issued" && <> · issuer <code>{offer.buying.issuer}</code></>}
                        </dd>
                      </div>
                      <div>
                        <dt>Price (from exact fraction)</dt>
                        <dd>
                          1 {offer.selling.code} = {offer.pricePerSellingUnit}{offer.priceExact ? "" : " (rounded)"} {offer.buying.code} · fraction <code>{offer.priceFraction.n.toString()}/{offer.priceFraction.d.toString()}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>Amount left</dt>
                        <dd>{offer.amountLeft} {offer.selling.code}</dd>
                      </div>
                      <div>
                        <dt>Balance locked by this offer</dt>
                        <dd data-testid="offer-locked-balance">
                          {offer.lockedAmount} {offer.lockedAsset.code} locked in selling liabilities
                        </dd>
                      </div>
                      {offer.lastModifiedTime && (
                        <div>
                          <dt>Last updated (UTC)</dt>
                          <dd><time dateTime={offer.lastModifiedTime}>{offer.lastModifiedTime}</time></dd>
                        </div>
                      )}
                    </dl>
                  </li>
                ))}
              </ol>
            )}

            {visibleOffers && visibleOffers.malformed > 0 && (
              <p className="data-source-note">{visibleOffers.malformed} malformed offer record(s) were ignored.</p>
            )}

            {visibleOffers?.nextCursor && (
              <button type="button" className="refresh-button" disabled={offersBusy} onClick={() => void loadOffers(visibleOffers.nextCursor ?? undefined)}>
                {offersBusy ? "Loading…" : "Load more offers"}
              </button>
            )}
          </div>
        )}
      </section>
    </PanelBoundary>
  </main>;
}
