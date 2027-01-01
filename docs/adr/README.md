---
lang: fr
module: global
topic: adr-index
audience: [developer]
tags: [adr, decisions, index]
status: stable
---

# ADR — Architecture Decision Records

> Décisions d'architecture/design actées, une par fichier `NNNN-titre.md`. Un ADR est
> **immuable** : s'il est remis en cause, créer un nouvel ADR qui le _supersede_ — ne pas
> réécrire l'ancien, sinon la trace du raisonnement disparaît avec la décision qu'il portait.
> Format léger : contexte / décision / alternatives écartées / conséquences.

| #                                                             | Titre                                                                                           | Statut   | Date       |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------- | ---------- |
| [0001](0001-docs-modules-emplacement-hybride.md)              | Docs des modules — emplacement hybride + versionnement frontmatter/git                          | accepted | 2026-05-20 |
| [0002](0002-schema-conference-webrtc-mediasoup.md)            | Schéma DB conférence WebRTC (mediasoup) — banc de test ORM + cible P15                          | accepted | 2026-05-21 |
| [0003](0003-orm-core-abstraction-repository-multi-orm.md)     | Architecture orm-core — abstraction Repository multi-ORM (3 risques + garde-fous P5.4)          | accepted | 2026-05-21 |
| [0004](0004-inference-llm-backend-supervise.md)               | Inférence LLM — backend supervisé, jamais embarquée dans le cœur                                | accepted | 2026-05-29 |
| [0005](0005-observabilite-prod-gate-env-audit-window.md)      | Observabilité prod — gate env des sévérités du cycle de vie + fenêtre d'audit à chaud           | accepted | 2026-06-01 |
| [0006](0006-configuration-unifiee-env-override.md)            | Configuration unifiée — une source Zod/module + override env générique `NF__*` + précédence     | accepted | 2026-06-28 |
| [0007](0007-clientkernel-isomorphe-contrat-runtime-client.md) | NodefonyKernel isomorphe — geler le contrat runtime client (design only, impl Phase 3.2)        | accepted | 2026-07-03 |
| [0008](0008-orm-drizzle-reference-sequelize-retire.md)        | ORM — Drizzle référence SQL, Mongoose pour NoSQL, Sequelize retiré sans dépréciation            | accepted | 2026-06-02 |
| [0009](0009-session-hybride-cookie-bff-jwt-api.md)            | Session hybride — cookie opaque BFF au navigateur, JWT aux API et aux agents                    | accepted | 2026-06-06 |
| [0010](0010-identite-iuser-module-user-separe.md)             | Identité — contrat `IUser` dans `@nodefony/user`, séparé du firewall                            | accepted | 2026-05-20 |
| [0011](0011-scope-de-requete-par-copie-prototypale.md)        | Portée de requête — un conteneur par requête, par copie prototypale, atteint par l'ALS          | accepted | 2026-09-26 |
| [0012](0012-calque-configuration-par-requete.md)              | Configuration — figée au démarrage, surchargée par requête sur liste blanche                    | accepted | 2026-09-26 |
| [0013](0013-terminal-de-developpement.md)                     | Terminal de développement — un seul propriétaire, un modèle d'écran pur, une invite à actions   | proposed | 2026-10-04 |
| [0014](0014-fichiers-environnement.md)                        | Fichiers d'environnement — un seul fichier, `.env`, jamais commité                              | accepted | 2026-10-05 |
| [0015](0015-page-de-connexion-servie-par-le-framework.md)     | Page de connexion — servie par le framework, un balisage, un moteur partagé                     | accepted | 2026-10-10 |
| [0016](0016-noms-courts-variables-modules.md)                 | Variables d'environnement des modules — le nom court se déclare sur son champ                   | accepted | 2026-10-12 |
| [0017](0017-ai-mecanique-mcp-hors-du-coeur.md)                | @nodefony/ai — la mécanique MCP hors du cœur, une porte se déclare                              | accepted | 2026-10-16 |
| [0018](0018-decorateurs-sans-metadonnees-de-type.md)          | Décorateurs — plus aucune métadonnée de type, routes typées par schéma                          | accepted | 2026-10-19 |
| [0019](0019-studio-sur-un-deploiement-dedie.md)               | Studio — la console d'administration sur un déploiement dédié                                   | accepted | 2026-10-23 |
| [0020](0020-entites-portables-description-neutre.md)          | Entités portables — la description appartient au framework, l'ORM n'en est qu'un adaptateur     | accepted | 2026-10-26 |
| [0021](0021-temps-reel-evenement-et-livraisons.md)            | Temps réel — un événement générique, plusieurs livraisons                                       | accepted | 2026-10-28 |
| [0022](0022-socket-temps-reel.md)                             | Socket temps réel — un canal, une enveloppe, un contrat pour les deux bouts                     | accepted | 2026-10-29 |
| [0023](0023-webhooks-evenements-et-abonnements.md)            | Webhooks — la livraison hors connexion d'un événement générique                                 | accepted | 2026-10-29 |
| [0024](0024-politique-csp-par-defaut.md)                      | Politique de sécurité du contenu — stricte par défaut, jamais bloquante                         | accepted | 2026-11-04 |
| [0025](0025-presence-repartie-d-un-canal.md)                  | Présence répartie d'un canal temps réel — portée par le canal lui-même                          | accepted | 2026-11-10 |
| [0026](0026-service-grpc-declare-par-un-module.md)            | Service gRPC — un point d'entrée déclaré par un module, servi par le pipeline                   | accepted | 2026-11-11 |
| [0027](0027-arret-en-deux-phases.md)                          | Arrêt de l'application — cesser de servir, puis libérer dans l'ordre inverse                    | accepted | 2026-11-14 |
| [0028](0028-temoins-nommes-pages-performance.md)              | Pages de performance — les témoins sont nommés, dans le décor                                   | accepted | 2026-11-16 |
| [0029](0029-travailler-en-demandes-de-fusion.md)              | Travailler en demandes de fusion — branches longues, maintenance et publication                 | accepted | 2026-11-21 |
| [0030](0030-services-portes-par-le-superviseur.md)            | Services portés par le superviseur de développement — un hôte, un plan, des états poussés       | accepted | 2026-11-23 |
| [0031](0031-messages-sortants.md)                             | Messages sortants — courriel, SMS, poussée et application, par un module complet                | proposed | 2026-11-29 |
| [0032](0032-modules-charges-selon-le-profil.md)               | Modules chargés selon le profil d'exécution — un module qui ne sert que le trafic se déclare    | accepted | 2026-12-11 |
| [0033](0033-hote-d-agents-normes-comme-frontieres.md)         | Héberger des agents de moteurs tiers — les normes comme frontières, une voie d'outils gouvernée | accepted | 2026-12-21 |
| [0034](0034-media-contrat.md)                                 | Média — le contrat du modèle partagé et du moteur audio du navigateur                           | accepted | 2026-11-29 |
| [0035](0035-media-lecteur-generique.md)                       | Média — un lecteur de streaming générique, sans framework, et son Web Component                 | accepted | 2026-12-06 |
| [0036](0036-media-console-performance-pi.md)                  | Média — console multipiste sur Pi 3 B+ : où part le fil audio, ce qu'on en décide               | accepted | 2026-12-05 |
