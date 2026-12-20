export type Locale = "en" | "fr";
export const en = {
  verify: "Verify a Testnet payment",
  hash: "Transaction hash",
  source: "Expected source",
  destination: "Expected destination",
  assetType: "Asset type",
  assetCode: "Asset code",
  issuer: "Expected issuer",
  invalidDestination: "Destination must be a valid Stellar G..., muxed M..., or Testnet contract C... address.",

  workspace: "Payments, prepared with care.",
  wallet: "Connect your wallet",
  balances: "Testnet balances",
  draft: "Prepare a payment draft",
  recipient: "Recipient G-address or muxed M-address",
  asset: "Asset",
  amount: "Exact amount",
  precision: "Up to 7 decimal places",
  intent: "Intent status",
  refresh: "↻ Refresh",
  loading: "Loading…",

  product: "Product", developers: "Developers", docs: "Docs", openApp: "Open app",
  menu: "Open navigation menu", language: "Language",
  hero: "Money should move at the speed of your product.",
  heroCopy: "Feyo makes Stellar payments explicit: check the recipient, review the exact unsigned transaction, and independently verify the result on the ledger — before anyone trusts a status.",
  testnetApp: "Open the Testnet app", readDocs: "Read the docs",
  heroNote: "Testnet only · Nothing is signed or sent · Apache-2.0",
} as const;
export type MessageKey = keyof typeof en;
export const fr: Partial<Record<MessageKey, string>> = {
  verify: "Vérifier un paiement Testnet",
  hash: "Hash de transaction",
  source: "Source attendue",
  destination: "Destination attendue",
  assetType: "Type d’actif",
  assetCode: "Code de l’actif",
  issuer: "Émetteur attendu",
  invalidDestination: "La destination doit être une adresse Stellar G..., M... multiplexée ou une adresse de contrat Testnet C... valide.",

  workspace: "Des paiements préparés avec soin.",
  wallet: "Connectez votre portefeuille",
  balances: "Soldes Testnet",
  draft: "Préparer un brouillon de paiement",
  recipient: "Adresse G ou adresse M multiplexée du destinataire",
  asset: "Actif",
  amount: "Montant exact",
  precision: "Jusqu’à 7 décimales",
  intent: "Statut de l’intention",
  refresh: "↻ Actualiser",
  loading: "Chargement…",

  product: "Produit", developers: "Développeurs", docs: "Documentation", openApp: "Ouvrir l’application",
  menu: "Ouvrir le menu de navigation", language: "Langue",
  hero: "L’argent devrait circuler au rythme de votre produit.",
  heroCopy: "Feyo rend les paiements Stellar explicites : vérifiez le destinataire, examinez la transaction exacte non signée et vérifiez indépendamment le résultat sur le registre avant de vous fier à un statut.",
  testnetApp: "Ouvrir l’application Testnet", readDocs: "Lire la documentation",
  heroNote: "Testnet uniquement · Rien n’est signé ni envoyé · Apache-2.0",
};
export function message(locale: Locale, key: MessageKey, values: Record<string, string> = {}): string {
  const template = (locale === "fr" ? fr[key] : undefined) ?? en[key];
  return template.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}
