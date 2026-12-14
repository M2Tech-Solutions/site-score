# Site Score — audit et optimisation de site web

Outil : `ob-plugin-site-score-score` (ci-après `SS`). Il interroge les API officielles PageSpeed Insights (4 catégories Lighthouse + données terrain CrUX) et Mozilla HTTP Observatory (en-têtes de sécurité), calcule le plan de correctifs priorisé et écrit un rapport .md. Ne recalcule jamais les scores toi-même : lis la ligne JSON.

## Commandes

- Audit complet des deux moteurs (prévois un timeout bash ≥ 210 s) : `SS audit --url https://exemple.com --strategy mobile`
- Un seul moteur : `SS psi --url URL [--strategy mobile|desktop]` · `SS obs --host exemple.com`
- Progression : `SS history [--url exemple.com] [--last 10]`
- Options détaillées : `SS help`

## Procédure d'optimisation

1. Lance `SS audit`, lis la ligne JSON (scores + plan priorisé) et le rapport .md (détail complet des échecs).
2. Confirme le périmètre avec l'utilisateur : site autorisé ? accès au code (dépôt git ou copie) ? Sans accès au code, livre le plan comme recommandations et arrête-toi là.
3. Rends les changements réversibles avant de toucher au code : branche git ou copie de sauvegarde.
4. **Objectif : le mieux possible dans les circonstances — pas 100/100.** Choisis **au plus 3 correctifs importants** dans le plan, et seulement ceux à impact réel : Observatory ≤ −5 pts, occasion Lighthouse ≥ 0,5 s, ou audit bloquant manifeste (accessibilité/SEO cassé). Laisse tomber les micro-ajustements (< 0,3 s de gain, quelques points, audits de détail) — ils restent documentés dans la livraison.
5. Applique ce lot **unique**, puis fais **un seul** re-audit de vérification. **Aucune boucle** : pas d'itérations successives, pas de retouches entre deux audits. Si un correctif casse le site, reviens en arrière et passe au suivant ; si le re-audit montre du reste à faire, il va dans la livraison, pas en nouveaux correctifs.
6. Livraison : tableau avant/après des 5 scores + correctifs appliqués + reste à faire documenté. Terminé là.

## Recettes fréquentes (adapter au serveur : .htaccess Apache, Nginx, CDN)

- Observatory : `Content-Security-Policy` (tester en Report-Only d'abord), HSTS `max-age=63072000` (preload seulement si tous les sous-domaines sont en HTTPS), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` ou CSP `frame-ancestors 'none'`, `Referrer-Policy: strict-origin-when-cross-origin`, COOP `same-origin`, CORP `same-origin`, redirection HTTP→HTTPS vers le même hôte d'abord, Subresource Integrity sur les scripts/styles externes.
- PSI images : WebP/AVIF, dimensions width/height explicites, lazy-loading natif, compression.
- PSI rendu : réduire/différer le JS non critique, débloquer le rendu, précharger les polices critiques avec `font-display: swap`.
- PSI cache/texte : `Cache-Control` long sur les statiques, gzip/brotli, minification CSS/JS.
- WordPress : plugin de cache (LiteSpeed Cache, WP Rocket), optimiseur d'images, limiter les plugins qui injectent CSS/JS partout.
- Accessibilité/SEO : contrastes, labels de formulaires, attributs alt, meta description et title uniques, liens descriptifs.
- CSP stricte et HSTS preload sont difficiles à inverser : proposer et faire confirmer avant d'appliquer.
