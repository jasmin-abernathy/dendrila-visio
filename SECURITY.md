# Politique de sécurité

Dendrila Visio est actuellement un logiciel alpha. Ne l'utilisez pas pour des consultations médicales réelles, des communications à haut risque ou des usages imposant une certification particulière sans une évaluation indépendante adaptée.

## Signaler une vulnérabilité

Pour un problème de sécurité, ne publiez pas de preuve d'exploitation ni de secret dans une issue publique. Utilisez le formulaire de contact du [Verger de l'Utile](https://verger.lepotager.org/#contact), en indiquant « Sécurité Dendrila Visio » et un moyen de vous recontacter pour convenir d'un échange confidentiel. Ne joignez pas de données sensibles au formulaire. Indiquez la version, l'impact, les étapes de reproduction sur une instance de test et les mesures de mitigation éventuelles.

Les bugs non sensibles peuvent être signalés dans les issues du dépôt.

## Exploitation responsable

- Utiliser HTTPS, un code organisateur fort et une configuration privée hors webroot.
- Limiter le nombre de participants, les invitations et les allocations TURN ; préférer des identifiants temporaires.
- Mettre à jour PHP et les navigateurs, sauvegarder et protéger la base SQLite, organiser la purge.
- Ne pas désactiver globalement les contrôles du serveur ni exposer des journaux, bases ou secrets.
- Consulter les limites documentées dans le README. Les tests automatisés ne constituent pas un audit de sécurité complet.

## Préversion du mode privé renforcé

- Mode expérimental, **désactivé** par défaut, exclusivement en duo.
- WebRTC DTLS-SRTP et SCTP/DTLS ; les deux personnes comparent hors réunion
  une empreinte SHA-256 calculée depuis les empreintes de leurs certificats
  DTLS et l'identifiant de session. La comparaison est locale, une
  discordance bloque la connexion. L'authenticité dépend de l'indépendance
  du canal de comparaison et de l'identité connue de l'interlocuteur.
- Les pistes ne sont pas attachées et le chat n'est pas utilisable tant que
  les deux navigateurs n’ont pas signalé leur confirmation. TURN privé obligatoire,
  sans repli STUN/direct, sélection relay-only exigée avant validation.
- Invitation à usage unique, admission manuelle, aucune notification mail
  ou export agenda en mode renforcé, enregistrement intégré interdit.
- La vérification est liée à une connexion. Renouveler le lien privé
  déconnecte l’invité et impose une nouvelle vérification. Un identifiant
  TURN déjà remis peut rester utilisable jusqu’à son expiration. Révoquer
  l’accès au salon ne supprime pas une allocation réseau déjà établie.
- La double authentification de l’organisateur est obligatoire pour activer le
  mode renforcé. Le secret TOTP reste sur le serveur et l’appareil configuré.
  Les codes de secours aléatoires de 96 bits sont conservés sous forme de
  HMAC. Le compteur et la consommation des codes sont suivis dans SQLite.
  Une restauration de sauvegarde peut réactiver des codes consommés. Après
  restauration, procéder à une rotation avant la remise en service.
- Risques résiduels : terminal ou service web compromis, capture externe,
  trafic et métadonnées, compromission du canal de comparaison, vol de lien
  (peut aussi provoquer un déni de service), hameçonnage en temps réel
  des codes TOTP. Un navigateur ne prouve pas la bonne foi de l’autre
  participant. L’application continue à dépendre du serveur qui distribue
  son JavaScript. Une clé d’accès WebAuthn reste une évolution possible.
- Les tests d'intégration automatisés ne constituent pas une évaluation
  indépendante. Voir les critères de déploiement dans docs/deployment.md.
  Maintenir l'avertissement sur les communications sensibles.
