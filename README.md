# Dendrila Visio

Prototype 0.1.0-alpha.1 de visioconférence privée sur hébergement mutualisé. PHP 8.1+ avec PDO SQLite, HTTPS, JavaScript natif et WebRTC. Aucun WebSocket, daemon, Node.js ou CDN côté production.

## Ce qui est implémenté

- Salons privés de 4 personnes, invitation aléatoire de 256 bits placée dans le fragment URL (non envoyé par HTTP).
- Création réservée à un code organisateur configuré hors du webroot ; invités sans compte ; sessions individuelles et contrôle d'accès à chaque signal.
- Connexions audio/vidéo en maillage, entrée micro/caméra coupés, activation indépendante, partage d'écran si le navigateur le permet.
- Retour caméra local silencieux et en miroir (uniquement le rendu local, pas les flux transmis ni le partage d’écran), agrandi seul ; en réunion, la personne qui parle occupe la vignette principale et les autres sont empilés en bas à droite. Après 1,5 seconde de silence, retour automatique en grille : deux personnes côte à côte, trois sur deux lignes (la dernière sur toute la largeur), quatre en 2 × 2, y compris sur mobile. La parole doit être confirmée pour revenir au premier plan. La détection repose sur le niveau audio local de chaque piste (pas de reconnaissance vocale, pas d'envoi de mesures au serveur), avec confirmation du signal et temporisation des changements. Aucun retour audio local. Lecture manuelle si le navigateur bloque l’autoplay, indicateur local du niveau réellement capté par le micro (sans restitution audio locale). Le partage d’écran dépend du navigateur.
- Chat par RTCDataChannel, sans historique serveur. Aucun enregistrement automatique.
- Signalisation par POST JSON sur la route applicative `/api` (Apache mod_rewrite), polling séquentiel, candidates ICE, expiration des salons après 4 h, purge opportuniste des sessions inactives après 120 s et signaux après 180 s. Fermeture par l'organisateur.
- STUN/TURN configurable, aucun service tiers par défaut. Sans STUN, les connexions sur des réseaux distincts sont souvent impossibles ; même avec STUN un TURN est parfois nécessaire.

## Installation

1. Cloner le dépôt dans un répertoire privé (par exemple ~/apps/dendrila-visio), définir le DocumentRoot sur son sous-répertoire public/ ou ne synchroniser que public/ vers le DocumentRoot existant. Ne jamais publier le dépôt complet, private/, .git ou les tests. Préserver la configuration ACME existante.
2. Copier private/config.example.php vers private/config.php. Configurer l'origine HTTPS exacte, un hash de code organisateur fort obtenu avec password_hash et un secret aléatoire de 32 octets minimum pour rate_secret. Garder la configuration et la base SQLite hors de tous les DocumentRoots ; droits 600 pour les fichiers privés et 700 pour le dossier. Si public/ est copié ailleurs, configurer DENDRILA_VISIO_CONFIG dans l'environnement PHP/Apache vers le fichier privé absolu. Ne pas ajouter de secret au dépôt.
3. Vérifier PDO SQLite, la transmission de l'en-tête Authorization et les directives Apache (mod_rewrite, .htaccess autorisé). Le client appelle `/api`, réécrit en interne vers `api.php` sans modifier la méthode, le contenu ni l'authentification. Un GET anonyme retourne 405 JSON et un POST poll anonyme 401 JSON. Un WAF peut toujours refuser un POST légitime : ne pas désactiver les protections générales et ne pas assimiler un refus du frontal à une validation applicative. Tester que private/config.php et la base sont inaccessibles via HTTP. Vérifier HTTPS/SNI, le renouvellement existant, les assets et le marqueur de version.
4. Si nécessaire, configurer un STUN et un TURN de confiance dans ice_servers selon RTCPeerConnection. Aucun TURN n'est installé par cette application. Pour un déploiement public durable, préférer des identifiants TURN temporaires ; une configuration statique doit être considérée comme connue par les invités.
5. Intégrer le site à la synchronisation Git existante avec rattrapage 15 minutes ; ne déployer que public/, préserver le runtime, les éventuels fichiers de configuration et .well-known/acme-challenge. Faire un essai à deux appareils sur réseaux distincts avant ouverture.

## Tests

Exécuter python3 tests/smoke.py (lance un PHP local et teste l'API sur une base temporaire), php -l public/api.php, node --check public/app.js. Le serveur PHP de test utilise `tests/router.php` pour reproduire la route Apache, sans inclure ce fichier dans le webroot. La CI exécute ces vérifications et un essai Chromium automatisé avec deux navigateurs, caméra/micro simulés, chat WebRTC et contrôles de débordement à six largeurs. Les captures des écrans d'accueil et de réunion sont conservées sept jours dans les artefacts CI. Un test WebRTC avec appareils et réseaux distincts, un audit sécurité et un contrôle visuel live restent indispensables avant utilisation réelle.

## Limites alpha

Maillage 4 maximum, pas de SFU, pas de reprise automatique ICE, pas de salle d'attente ni de récupération du code organisateur. Les invitations sont des secrets partageables ; toute personne qui possède le lien peut rejoindre le salon s'il reste de la place. L'organisateur peut le fermer ; s'il quitte, les invités peuvent rester jusqu'à expiration. La purge physique du SQLite dépend des requêtes suivantes et une maintenance périodique est recommandée. Les adresses ICE/SDP sont temporairement visibles par le serveur et les navigateurs participants. WebRTC chiffre les flux en transit, sans authentification cryptographique indépendante du serveur ; ne pas présenter cette version comme une solution pour communications à haut risque. Pas de garantie de compatibilité tous réseaux. La licence envisagée est AGPL-3.0-or-later ; à confirmer avant publication externe.

## Cible

visio.advarp.org ; dépôt privé pendant les tests. Conserver le certificat et le sous-domaine déjà créés, sans réactiver Galène.

## Outillage o2switch

Le script CLI tools/install.php initialise une configuration privée et un code organisateur aléatoire sans les exposer dans les logs. tools/deploy-o2switch.sh est limité au DocumentRoot de visio.advarp.org, préserve les fichiers existants, utilise une clé de lecture dédiée et vérifie les assets HTTPS. Examiner le dry-run/inventaire et les règles locales avant la première installation. L'autorisation GitHub de la clé et l'inscription au contrôleur de synchronisation sont des opérations d'infrastructure distinctes.

## Profil RésoSoin de démonstration (branche de travail)

**Aucune consultation réelle ni donnée de santé.** Le mode général reste le défaut. Pour une instance indépendante, configurer mode = resosoin-demo, un code organisateur distinct, un fichier resosoin-demo.sqlite hors webroot et une origine HTTPS visio-demo.* (HTTP loopback réservé aux tests). Ne pas réutiliser le serveur ni le stockage advarP. Deux participants, alias fixes, reconnaissance explicite de la démonstration, invitation individuelle consommée au premier usage et valable dix minutes maximum, salle de 30 minutes maximum, admission/refus côté serveur, aucun signal avant admission, fermeture à la sortie du praticien. Le chat et le partage d’écran sont désactivés dans l’interface de démonstration ; l’application ne contrôle pas le contenu des flux. Les jetons restent en mémoire et ne survivent pas au rechargement. Le code organisateur n'est pas une authentification professionnelle vérifiée.

Configurer un cron privé de purge à la minute (php tools/purge-resosoin-demo.php /chemin/prive/config.php) avec les droits du compte de service. La purge logique et SQLite secure_delete ne garantissent pas l'effacement des backups, journaux système ou caches ; ceux-ci doivent être traités séparément. Tests : python3 tests/resosoin_demo.py. Aucun certificat HDS, aucun déploiement, aucun fournisseur TURN validé ; avant production : authentification réelle, droit par rendez-vous, gestion des identités et des jetons, audit sécurité indépendant, AIPD si nécessaire, réseau multi-appareils, hébergement et exploitation qualifiés.

La reprise ICE du profil de démonstration est bornée à trois tentatives par incident, par le pair chargé des offres (l'autre peut demander la reprise). Un watchdog ferme localement la session après expiration ou 25 secondes sans réponse du serveur. Le test Chromium de démonstration vérifie le parcours d'admission et une renégociation ICE déclenchée artificiellement ; cela ne remplace pas un test de changement de réseau réel.
