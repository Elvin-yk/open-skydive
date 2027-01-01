# Publishing Valen Skydive guides

- Edit user instructions once, here in `en/` and `zh-Hans/`. The website pulls both trees from `main`. Keep both sets of `reference/` pages concise and link to developer notes in `docs/` for details.
- Describe the latest desktop release. Label source-only behavior explicitly. Keep history in `docs/releases/`. Use `<ValenSkydiveDownloads />` and `<RecentReleases />` for release data.
- In the same PR as a user-facing change, link the affected guides and name the build checked. For a removed feature also check screenshots, links, issue forms and website navigation.
- Before release, follow both quick starts from download to interruption on a fresh profile. On upgrade, check the saved connection and active mode. Preview the site with `npm run sync:docs`, `npm run sync:releases`, `npm run build` and `npm run check-links` in the sibling website checkout.
