# ORBIT BLR 🚀

**Discover. Connect. Build.**  
*India-wide discovery for technology events, workshops, conferences, communities and hackathons — online, hybrid and in person.*

---

## 🌟 Mission & Overview

**ORBIT BLR** helps students, developers, founders and technology communities discover opportunities across India. It combines city calendars, online-event listings and hackathon feeds, then links people to organiser-controlled event and registration pages.

### Key Pillars:
1. **India-wide discovery:** City coverage includes Bengaluru, Delhi NCR, Mumbai, Hyderabad, Pune, Chennai, Kolkata, Ahmedabad, Jaipur, Kochi, Indore, Nagpur, Coimbatore, Lucknow, Bhopal and Chandigarh, plus online events.
2. **Events and hackathons:** Separate feeds for technology meetups, workshops, conferences and hackathons.
3. **Transparent admission status:** Free, paid or unconfirmed pricing is shown only when supported by the source. Unverified details are not presented as facts.
4. **Organiser-first registration:** Event records retain organiser event pages and event-specific registration destinations.
5. **Perk transparency:** Goodies, certificates and food remain **Confirmed**, **Limited/Raffle**, **Conditional** or **Unverified** only when source evidence supports the label.
6. **Automatic maintenance:** Scheduled discovery imports candidate listings, deduplicates records and archives completed events. Open pages refresh from the public events API.

---

## 🏗️ Architecture & Technology Stack

- **Framework:** [Next.js 15](https://nextjs.org/) (App Router, Server Components & Server Actions)
- **Runtime:** [React 19](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/)
- **Visual & UI:** [Tailwind CSS](https://tailwindcss.com/) with custom Deep Space Dark theme (`#070A12`, elevated surfaces `#111827`, signal accent `#CAFD79`, highlights `#67E8F9`)
- **3D Interactive Centerpiece:** [Three.js](https://threejs.org/) interactive WebGL canvas with raycasting nodes, orbital rings, particle cloud, and low-power responsive fallback
- **Icons:** [Lucide React](https://lucide.dev/)
- **Typography:** Syne (display headings), DM Sans (body copy), and IBM Plex Mono (technical metadata)
- **Database:**
  - **Local / Default:** Zero-config high-performance SQLite via Node.js native `DatabaseSync` (`./data/orbit.db`)
  - **Cloud / Production:** Ready for PostgreSQL / Supabase / Neon using the included `schema.sql` migration script
- **SEO & Structured Data:** Semantic HTML5, Schema.org `Event` JSON-LD markup for rich Google search snippets, dynamic `sitemap.xml`, and `robots.txt`.

---

## 🚀 Quick Start & Local Development

### Prerequisites:
- Node.js `v20+` or `v22+` / `v24+`
- npm `v10+`

### Installation:

```bash
# Clone or navigate to the project directory
cd "Orbit Bengaluru"

# Install dependencies
npm install

# Start development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### Build & Production Run:

```bash
npm run build
npm start
```

---

## 🔄 Discovery, review & operations

The production application uses PostgreSQL through `DATABASE_URL`. A scheduled maintenance route archives completed events and runs the discovery importer.

The scheduled importer reads Techsnap's public India-wide city calendars, online-event index, open-hackathon feed and city hackathon pages. Techsnap in turn lists sources such as Luma, Meetup, Commudle, GDG, KonfHub, Devfolio, Unstop and organiser submissions. Every imported record must have a detail page, an organiser event page and an event-specific registration destination.

New records retain their source URLs and verification notes. Duplicate candidates are matched against registration URL, slug and event name/date. Price, eligibility, registration status and perks are not guessed when the source does not confirm them.

- **Daily schedule:** `/api/cron/events-maintenance` (protected by `CRON_SECRET` or `ORBIT_API_SECRET`).
- **Public discovery API:** `GET /api/events` with filters such as `type`, `city`, `price`, `q` and `when`.
- **Community suggestions:** `POST /api/suggest`; submissions enter a review queue and are not auto-published.

The old `/admin` and `/api/admin/*` endpoints are retired and return 404. Do not use the legacy admin import examples from older project versions.

---

## 🧪 Testing & Verification Suite

ORBIT BLR includes a verification test suite:

```bash
# Verify database schema, seed data, and deduplication logic
node tests/verify-system.mjs

# Verify all live HTTP API endpoints against running server
node tests/test-live-api.mjs
```

---

## 🚢 Deployment Guide

### Deploying to Vercel:
1. Connect the GitHub repository to Vercel.
2. Configure `DATABASE_URL` for the production PostgreSQL database.
3. Configure `CRON_SECRET` for Vercel scheduled requests and `ORBIT_API_SECRET` for authorised integrations.
4. Set `NEXT_PUBLIC_APP_URL` to `https://orbit-blr.vercel.app`.
5. Deploy the production branch and confirm the scheduled maintenance/discovery route is registered.

---

## 📄 License & Disclaimer

ORBIT BLR is an independent discovery directory serving technology communities across India. We are not officially affiliated with Google, AWS, Microsoft, Cisco, or any listed event organizers. All trademarks belong to their respective owners.
