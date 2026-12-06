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
