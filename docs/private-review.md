# Dendrila Visio • dossier de recette et de revue indépendante

## Mandat proposé

Évaluer si la version fournie protège une réunion à deux contre un lien divulgué,
une personne non admise, une erreur de destinataire, un relais indisponible
et une signalisation non fiable. Évaluer séparément le compte organisateur,
le client livré par HTTPS, le traitement des métadonnées et le relais. Préciser
les usages couverts et les risques qui subsistent, notamment le contrôle du
serveur web ou d’un appareil. L’application ne revendique aucune certification.

Identifier le commit et les versions PHP, SQLite, navigateur et Coturn.
N’utiliser que des comptes de test, des pseudonymes et des médias fictifs.
Fournir au tiers un environnement de recette distinct. Définir les domaines
autorisés, les horaires, le contact d’arrêt et la date de suppression des données.
Ne transmettre ni secret réel, ni lien de production, ni fichier de configuration
non expurgé. Obtenir l’autorisation écrite du responsable de l’environnement.

## Surfaces à examiner

| Composant | Garantie attendue | Limite à documenter |
| --- | --- | --- |
| Organisateur | Mot de passe et TOTP pour créer, facteur requis aussi lors de la récupération et de la gestion des réunions | Vol du téléphone, hameçonnage, restauration d’une base ancienne |
| Invitations | Une admission par lien privé, autorisation de gestion limitée à une programmation et quinze minutes | Une personne ayant volé un lien peut occuper la salle d’attente |
| WebRTC | Les deux personnes comparent la valeur entière par un canal authentifié distinct. Les deux clients officiels attendent les deux confirmations | Identité déclarative, client modifié ou serveur distribuant du code altéré |
| Coturn | Chemin relayé aux deux extrémités, identifiants invités remis après admission, aucun repli direct | Le relais voit les IP, horaires et volumes. Les identifiants déjà émis expirent séparément |
| Stockage | Pas de contenu de discussion ni de média enregistré par le serveur applicatif, durée limitée pour les signaux | Les noms, métadonnées et autorisations existent temporairement. Examiner aussi logs et sauvegardes |
| Exploitation | Configuration privée hors web, accès système restreints, mises à jour et purge suivies | Dépendances d’hébergement, droits d’administration et copies résiduelles |

## Feuille de recette terrain

Pour chaque ligne, relever la date, le commit, les appareils, les versions,
les réseaux, le résultat et une preuve expurgée. Ne jamais joindre de capture
montrant une clé, une invitation, une empreinte réelle ou une adresse réseau.

| Scénario | Critère de réussite | Résultat terrain |
| --- | --- | --- |
| Kubuntu et Android, Wi-Fi et réseau mobile | Les deux appareils voient la même empreinte et la vidéo et le son fonctionnent dans les deux sens après validation | À tester |
| Firefox et Chromium, puis Safari et Chrome mobile | Le trajet et les certificats sont vérifiés ou le navigateur refuse clairement la connexion | À tester |
| Invitation déjà utilisée, invité en attente | Aucune seconde entrée, aucun flux avant admission, aucun identifiant TURN invité avant admission | À tester |
| Une seule confirmation puis deux | Aucune piste sortante, partage ou messagerie avant la seconde confirmation | À tester |
| Empreintes discordantes | Blocage des deux côtés, aucun média transmis | À tester |
| Relais indisponible ou changement de réseau | Pas de repli direct. Si la connexion est perdue, l’application ferme les échanges | À tester |
| Nouveau lien pendant un appel | Ancien lien inutilisable, invité déconnecté, appareils coupés et nouvelle vérification exigée | À tester |
| Clôture et interruption de la signalisation | Fin au prochain contact après clôture, arrêt local après perte prolongée de signalisation | À tester |
| Mot de passe oublié, secours puis rotation | Aucun contournement du second facteur, aucun code de secours réutilisable | À tester |
| Annulation isolée puis révocation générale | Les autres liens survivent à l’annulation isolée et deviennent invalides après révocation générale | À tester |
| Aucune visite et tâche de purge | Les données échues disparaissent. Les marqueurs d’utilisation des codes restent présents | À tester |

## Livrables à demander

1. Un rapport qui indique le périmètre, la version, les hypothèses, les exclusions
   et les scénarios réellement exécutés.
2. Des constats classés par gravité avec impact, recommandation et preuve expurgée.
3. Une contre-vérification après corrections et une liste des risques acceptés
   par le responsable du service.

Conserver l’avertissement d’usage expérimental tant que les résultats ne
justifient pas un changement. Les essais automatisés sur un seul hôte ne
valident ni le parcours sur réseaux indépendants ni l’instance déployée.
