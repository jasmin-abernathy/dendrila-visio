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
  l'utilisateur n'a pas vérifié son interlocuteur. TURN privé obligatoire,
  sans repli STUN/direct, sélection relay-only exigée avant validation.
- Invitation à usage unique, admission manuelle, aucune notification mail
  ou export agenda en mode renforcé, enregistrement intégré interdit.
- La vérification est liée à une connexion : recréer un salon en cas de
  départ, rechargement ou erreur. Les échanges ordinaires gardent leur
  fonctionnement antérieur.
- Risques résiduels : terminal ou service web compromis, capture externe,
  trafic et métadonnées, compromission du canal de comparaison, vol de lien
  (peut aussi provoquer un déni de service). L'authentification du compte
  organisateur repose encore sur mot de passe/récupération par e-mail ;
  une MFA/passkey doit être étudiée avant ouverture au public.
- Les tests d'intégration automatisés ne constituent pas une évaluation
  indépendante. Voir les critères de déploiement dans docs/deployment.md.
  Maintenir l'avertissement sur les communications sensibles.
