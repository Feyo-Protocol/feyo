---
name: Feyo
status: proposed
colors:
  ink: "#010110"          # Privy h1, measured
  ink-soft: "#2E2E3D"     # Privy body text, measured
  muted: "#70707D"        # Privy muted heading span and copy, measured
  canvas: "#FFFFFF"
  canvas-soft: "#F8F9FC"  # Privy alternate section, measured
  line: "#E6E8EF"
  accent: "#087352"       # Feyo mint, darkened for AA text on white and mint-soft
  accent-bright: "#15D7A0" # Feyo brand mint, for marks and dots only
  accent-soft: "#E3F8F0"
typography:
  family: "Geist Sans (already in the project)"
  display: { size: 58px, line: 64px, weight: 400, tracking: -0.03em }   # Privy h1
  h2: { size: 42px, line: 48px, weight: 400, tracking: -0.03em }        # Privy h2
  h3: { size: 18px, line: 26px, weight: 500 }
  body: { size: 16px, line: 26px }
  small: { size: 14px, line: 22px }
radius: { card: 8px, panel: 14px, pill: 100px }   # Privy cards 8px, buttons 100px
spacing: { section: 80px, section-mobile: 56px, gutter: 24px }  # Privy section padding 80px
---

# Feyo design

## Overview
Status: proposed (not yet approved on screen by the maintainer).
Calm, light and exact. The product is about checking money, so the page should feel quiet and sure: large regular-weight headings, few words, lots of space, and the real product shown instead of decoration.

## Colors
Ink on white, with soft grey bands. The mint accent marks one action or one success per view, never large areas. Dark mode stays for the workspace; the landing page is light only.

## Typography
Regular weight (400) for headings, never bold. Each heading ends with a muted half that says *why* ("…, in one place."). Body copy stays under 70 characters a line.

## Layout
12-column container, 1200px max. Sections 80px apart. Hero: copy left, real product frame right. Lists in borderless columns rather than boxed cards.

## Elevation & Depth
Flat. One soft shadow only on the product frame in the hero. Cards use a 1px line, no shadow.

## Shapes
Buttons are 40px pills. Cards 8px, product panels 14px.

## Motion & Micro-interaction
150ms colour and border transitions on hover. One continuous 28s marquee on the works-with row, paused on hover and static under reduced motion. No entrance animations.

## Voice & Content Strategy
Plain words, short sentences. Say what works today; never claim Mainnet or real money. Numbers on the page must come from GitHub or the code.

## Components
Pill button (dark, outline), product frame, works-with marquee, feature column, step row, package link, code card, workspace sidebar.

## Do's and Don'ts
Do show real screens and real numbers. Don't use gradients, icon-in-a-box grids, all-caps eyebrows on every section, or bold display type.

## References and picks
- landing · whole page · Privy (https://www.privy.io) · same domain (wallets, stablecoins, developers); calm light layout, regular-weight type with a muted clause, pill buttons, stat row, centred closing call to action. Measured with DevTools on 2026-12-24.
- landing · hero visual · Linear (https://linear.app) · shows the real product UI as the hero instead of illustration.
- workspace · app shell · shadcn/ui dashboard example (https://ui.shadcn.com/examples/dashboard) · one ~250px left sidebar, 14px items with 16–18px line icons, small muted group labels, page title then summary cards.
- landing · features · MoonPay Commerce (https://www.hel.io) · features shown as tiles with small pictures of real screens instead of text lists; hero states the product in one sentence.
- Not used: Mercury and Resend (dark, editorial, video-led: too heavy for a checking tool); Phantom (playful 3D art).

## Screens and states
Landing: hero, scrolling works-with row, features, flow, developers, closing call to action, footer. No project-stats row (maintainer decision, 2026-12-24).
Workspace: one sidebar on every /app page (Home, Pay, Get paid, Check, Account), search at the top, drawer below 1024px; home has quick actions (Send, Request, Receive, Verify), getting started, then sections for account, send, track, tools.

## Proposed changes to the look
Moves the landing page from navy-and-mint to a light layout. Needs the maintainer's approval on screen.
