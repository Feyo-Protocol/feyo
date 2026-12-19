# Recorded Stellar Testnet statement histories (2026-12-19 UTC)

These are projected **real public Testnet** Horizon account balances, effects,
transactions (fee metadata), and operation records. Each account fixture identifies
the exact account endpoint, observed latest-ledger header, independently fetched
ledger close time, and history endpoints. History was paged from account creation
in ascending order and filtered at the captured ledger ceiling. Each closing
balance is the independent account response, not a sum of effects. One source's
account endpoint returned Horizon's not-found 404 at the captured ledger after
its recorded account-merge removal; its zero balance is established by both the
absence and complete removal history. Fixture projections exclude envelope and
signed XDR, signatures, memo information, and links not required for accounting.

| Fixture | Recorded activity |
| --- | --- |
| GCAFETFD, GAVVJBY5, GDS7UQUB | Pool deposits, classic payments, strict-send paths and order-book/pool trades |
| GATZTVJK, GCK5ZLQ2 | Claimable balance creation/claimant creation/claim, debit and credit |
| GCQBFCWI, GBIRMCQQ, GB2WLY4H | Payment, account creation and merge recipient/source |
| GBICDCAN | Two genuine pool deposits and two withdrawals |
| GDRBM6CE, GB5O4GOL | Affected trustor and separate issuer in actual revocations |

The independent RPC result metadata in `revocations-meta.json` is **ledger-entry
metadata**, not a signed envelope. It records the successful exact transaction
hash and ledger plus the particular Horizon authorization operation's trustor.
The trustor's removed pool-share balance of 100.1234567 is derived from the
pre-removal LedgerEntryState and removed LedgerKey. It is not charged to the
issuer. Claimable balances are not spendable credits until claim effects occur.
The second issuer revocation is recorded to prove both issuer-side effects are
excluded. RPC source URLs and public transaction hashes are in the fixture.

Date boundaries: before observed account creation, all starting balances are
zero. The account snapshots are fixed at their recorded UTC close time rather
than silently treated as end-of-day snapshots. Tests exercise a nonzero opening
at the actual revocation operation's ledger boundary, a withdrawal UTC-day range,
and each complete recorded history. If archived RPC metadata is no longer
retained, or a transaction/operation identity is incomplete, production refuses
to claim reconciliation. Deterministic generated XDR tests cover multiple pool
removals, malformed/missing evidence, issuer/trustor separation and paging. No
funded transaction, secret key or new Testnet state was created to obtain these
fixtures.

Manual read-only verification using the implementation on December 19 also
observed fully reconciled affected trustor (ledger 6333798), issuer (6333800),
and merged account (6333801), with zero differences and zero unknown effects.
Those are separate observations from the checked-in immutable fixtures.
