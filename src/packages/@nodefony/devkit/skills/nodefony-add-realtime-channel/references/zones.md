# Zones du pare-feu et temps réel — qui joint quoi, et comment traverser

> Chargé depuis `SKILL.md` §2. Décision qui fait foi : ADR-0022 §11 (« Une socket par
> zone »), dans la documentation du framework.

## 1. Les rôles de la zone s'appliquent au temps réel

- **Sans décision de RÔLE, les rôles de la ZONE s'appliquent** — comme une route HTTP sans
  `@IsGranted`. Une socket ouverte par une zone qui exige `ROLE_ADMIN` ne lit, n'écrit et
  n'appelle rien qui ne porte pas lui-même `roles` : un `ROLE_USER` y est refusé même sur un canal
  sans politique. Une politique `roles: [...]` tranche à la place de la zone ; `authenticated`,
  `scopes`, `allow` ou `roles: []` ne tranchent pas le rôle, la zone s'y ajoute.
- **`subscribe`, `unsubscribe`, `ping` et `api.request` sont RÉSERVÉS** : ce sont les noms du
  protocole. Une **entrée** (`@RealtimeInbound`) qui en porte un est ignorée, avec une ERROR au
  démarrage qui demande de la renommer — la notification `ping` est le battement, elle passe sans
  contrôle. Une **action** de même nom reste permise : c'est une requête, jugée.

## 2. Entre deux zones, le serveur relaie

Une socket entrée par la zone `maison` ne lit jamais un canal de la zone `admin` : la preuve plus forte
qu'`admin` peut exiger serait contournée par un cookie entré ailleurs. Pour faire traverser une
information, un service écoute le canal source et republie ce qui doit passer dans un canal de
l'autre zone, qui garde sa propre politique :

```ts
const hub = getRealtimeHub();
hub.listen("net:alerts", (alert) => {
  hub.publish("maison:alerts", summarize(alert)); // seul le résumé traverse
});
```

`listen` est une écoute passive : il ne fait pas exister le canal pour les autres. Sinon, le
navigateur ouvre une socket par zone, ou la configuration met les deux routes dans la même zone.

## 3. Voisins

| Besoin                                                       | Skill                      |
| ------------------------------------------------------------ | -------------------------- |
| Déclarer une zone, son motif, ses rôles par défaut           | `nodefony-protect-route`   |
| Relire un relais entre zones avant de dire « fait »          | `nodefony-security-review` |
| Un compte refusé sans raison visible, une ERROR au démarrage | `nodefony-troubleshoot`    |
| Ouvrir une socket par zone côté navigateur                   | `nodefony-client`          |
