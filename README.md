# Site Score

Audit web automatisé en un seul appel : **PageSpeed Insights** (Google, 4 catégories Lighthouse + données terrain CrUX) et **Mozilla HTTP Observatory** (en-têtes de sécurité). L'outil calcule un **plan de correctifs priorisé**, écrit un **rapport .md** lisible, et garde un **historique des notes** pour suivre la progression d'un site d'un audit à l'autre.

Le skill `site-score` guide ensuite l'agent avec une **discipline anti-boucle** : confirmer le périmètre (accord du propriétaire, sauvegarde réversible), appliquer **au plus 2-3 correctifs importants** du plan (impact réel seulement — pas de micro-ajustements), faire **un seul** re-audit de vérification, puis livrer l'avant/après avec le reste à faire documenté. L'objectif est le meilleur score atteignable dans les circonstances, pas un 100/100 artificiel.

## Ce que ça donne

`ob-plugin-site-score-score audit --url https://exemple.com --strategy mobile` renvoie une ligne JSON :

- scores PSI : performance, accessibilité, bonnes pratiques, SEO (sur 100) + données terrain CrUX ;
- note Observatory : A+ à F, score, échecs avec recommandations et liens MDN ;
- `plan` : correctifs priorisés (en-têtes de sécurité d'abord, puis occasions Lighthouse par gain décroissant, puis accessibilité/SEO) ;
- `report` : chemin du rapport .md détaillé (par défaut dans `~/workspace`).

## Commandes

```sh
ob-plugin-site-score-score audit --url https://exemple.com [--strategy mobile|desktop] [--file RAPPORT.md] [--overwrite]
ob-plugin-site-score-score psi --url https://exemple.com [--strategy mobile|desktop]
ob-plugin-site-score-score obs --host exemple.com
ob-plugin-site-score-score history [--url exemple.com] [--last 10]
ob-plugin-site-score-score help
```

## Configuration (optionnelle)

Une seule setting : `psi_api_key` — clé API PageSpeed Insights gratuite (Google Cloud → PageSpeed Insights API, 25 000 requêtes/jour). Sans clé, l'outil utilise le quota anonyme de Google, souvent épuisé : l'erreur le dit explicitement. Voir CONFIG.md pour la marche à suivre.

## Limites honnêtes

- La note parfaite n'est pas garantie automatiquement : l'outil analyse, priorise et vérifie ; les correctifs sont appliqués par l'agent sur un site auquel il a accès, avec sauvegarde réversible et validation des changements difficiles à inverser (CSP stricte, HSTS preload).
- Observatory scanne un domaine public via l'API MDN ; un site local n'est pas scannable.
- Un re-scan Observatory du même domaine renvoie le résultat récent pendant la période de fraîcheur imposée par MDN (environ 60 s).

## Structure

- `score.ts` — l'outil unique (sous-commandes audit/psi/obs/history/help).
- `skill/skill-body.md` — copie canonique du corps du skill installé (identique à `skills[0].body` du manifeste).
- `score.test.ts` — tests hermétiques de la logique pure (aucun réseau).

## Développement

```sh
bun test        # tests hermétiques (aucun appel réseau)
ob-plugin doctor ~/plugins-create/site-score
```
