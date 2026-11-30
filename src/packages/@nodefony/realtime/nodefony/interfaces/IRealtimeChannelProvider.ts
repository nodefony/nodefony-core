/**
 * Ce que rend la fabrique d'un canal quand elle a plus à dire que son seul
 * nettoyage : de quoi servir l'état courant à chaque nouvel abonné.
 *
 * La fabrique d'un canal (`@RealtimeChannel`, `createRealtimeChannel`) n'est
 * appelée qu'au PREMIER abonné ; les suivants rejoignent le provider partagé
 * sans que l'application en soit prévenue. Un canal d'ÉTAT (une jauge, le statut
 * d'une machine) laissait donc tout abonné tardif sans rien jusqu'au prochain
 * changement. `snapshot` est ce crochet : le hub l'appelle pour CHAQUE nouvel
 * abonné, juste après l'acquittement de son abonnement, et lui envoie — à lui
 * seul — ce qu'elle rend. Le hub ne garde aucune copie : l'application, qui
 * connaît son état, le donne au moment où on le lui demande.
 *
 * @example
 *   @RealtimeChannel("machine:status")
 *   status(channel: string, publish: RealtimePublish): IRealtimeChannelProvider {
 *     const off = this.machines.onChange((s) => publish(channel, s));
 *     return { dispose: off, snapshot: () => this.machines.current() };
 *   }
 */
export interface IRealtimeChannelProvider {
  /**
   * Libère ce que la fabrique a démarré (écouteur, minuteur) ; appelé au dernier
   * désabonné. Absent : rien à libérer.
   */
  readonly dispose?: (() => void) | undefined;
  /**
   * L'état courant du canal, envoyé à chaque nouvel abonné — et de nouveau à un
   * client qui redemande un canal qu'il tient déjà (MQTT 5 [MQTT-3.8.4-4]).
   *
   * **L'état passe TOUJOURS avant le direct**, synchrone ou non. Une Promise (lecture
   * en base) n'y change rien : tant qu'elle attend, ce qui est publié sur le canal
   * est retenu pour CET abonné, puis livré après l'état, dans l'ordre. Un état lu
   * avant une mise à jour ne peut donc jamais l'écraser à l'écran.
   *
   * Ce que l'ordre ne garantit pas : un message publié PENDANT la lecture peut
   * figurer aussi dans l'état lu. Un état qui est une LISTE (historique d'un salon)
   * s'applique donc en dédoublonnant par identifiant ; un état qui est une valeur
   * (statut, jauge) n'a rien à faire — la dernière reçue est la bonne.
   *
   * Une Promise qui échoue, ou une attente pendant laquelle plus de 1 024
   * messages s'accumulent, libère l'abonné sans état : il reçoit le direct
   * retenu, et un avertissement le dit.
   *
   * @returns un objet, un tableau ou des octets — comme `publish` — ou une
   *   Promise qui les rend ; `undefined` = rien à envoyer.
   */
  readonly snapshot?:
    (() => object | undefined | PromiseLike<object | undefined>) | undefined;
}
