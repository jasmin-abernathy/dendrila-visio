# Dendrila Visio

[![Licence AGPL-3.0-or-later](https://img.shields.io/badge/licence-AGPL--3.0--or--later-blue)](LICENSE) · [Signaler une vulnérabilité](SECURITY.md)

**Logiciel libre auto-hébergeable — version alpha.** Code source disponible pour l'usage, l'étude, la modification et la redistribution, dans les conditions de l'AGPL. Le dépôt ne contient aucune configuration d'instance réelle.

Prototype 0.1.0-alpha.2 de visioconférence privée sur hébergement mutualisé. PHP 8.1+ avec PDO SQLite, HTTPS, JavaScript natif et WebRTC. Aucun WebSocket, daemon, Node.js ou CDN côté production.

## Télécharger et installer

<!-- installation-download:start -->
[**Télécharger Dendrila Visio — v0.1.0-alpha.5 (ZIP d'installation)**](https://github.com/jasmin-abernathy/dendrila-visio/releases/download/v0.1.0-alpha.5/dendrila-visio-install.zip) · [SHA-256](https://github.com/jasmin-abernathy/dendrila-visio/releases/download/v0.1.0-alpha.5/SHA256SUMS.txt)
<!-- installation-download:end -->

[Autres versions et notes de publication](https://github.com/jasmin-abernathy/dendrila-visio/releases).

L'archive d'installation contient les fichiers publics, l'assistant CLI, la configuration d'exemple et la documentation. Décompressez-la **hors de la racine web**, lancez l'assistant et publiez uniquement le dossier `public/`. Aucun secret, fichier SQLite d'instance ou dépendance Node.js n'est inclus. Consultez [le guide de déploiement](docs/deployment.md) pour les prérequis et les mises à jour.

## Ce qui est implémenté

- Salons privés de 4 personnes par défaut (2 à 8 configurables, 5 à 8 expérimentales), invitation aléatoire de 256 bits placée dans le fragment URL (non envoyé par HTTP).
- Création réservée à un code organisateur configuré hors du webroot ; invités sans compte ; sessions individuelles et contrôle d'accès à chaque signal.
- Connexions audio/vidéo en maillage, entrée micro/caméra coupés, activation indépendante, partage d'écran si le navigateur le permet.
- Retour caméra local silencieux et en miroir (uniquement le rendu local, pas les flux transmis ni le partage d’écran), agrandi seul ; en réunion, la personne qui parle occupe la vignette principale et les autres sont empilés en bas à droite. Après 1,5 seconde de silence, retour automatique en grille : deux personnes côte à côte, trois sur deux lignes (la dernière sur toute la largeur), quatre en 2 × 2, y compris sur mobile. La parole doit être confirmée pour revenir au premier plan. La détection repose sur le niveau audio local de chaque piste (pas de reconnaissance vocale, pas d'envoi de mesures au serveur), avec confirmation du signal et temporisation des changements. Aucun retour audio local. Lecture manuelle si le navigateur bloque l’autoplay, indicateur local du niveau réellement capté par le micro (sans restitution audio locale). Le partage d’écran dépend du navigateur.
- Demande de parole : lever/baisser la main, point orange sur la vignette même sans caméra ; à partir de trois participants, positions de la file numérotées selon l’ordre de réception par le serveur. Chaque participant contrôle sa propre main ; elle disparaît au départ ou à la reconnexion. La file est temporaire, propre au salon, synchronisée via les requêtes de signalisation existantes ; elle ne force pas la sélection de l’orateur.
- Chat par RTCDataChannel, sans historique serveur. Aucun enregistrement automatique.
- Test local avant l’entrée : caméra en miroir, niveau micro, son de test et choix des périphériques exposés par le navigateur. Les captures de test s’arrêtent avant l’entrée. Aucun média n’est envoyé pendant le test.
- Affichage au choix : automatique, grille fixe, personne ou partage d’écran épinglé. Le réglage est local et peut être associé au mode audio seul ou audio et partage d’écran. Le mode économe suspend les flux vidéo concernés à la source entre clients compatibles.
- Partage natif du lien sur les navigateurs compatibles et copie du lien disponible. L’organisateur peut verrouiller les nouvelles entrées. Les personnes déjà présentes peuvent reprendre leur session tant que leur jeton est valable. La file de parole est visible par nom et la position personnelle est annoncée au lecteur d’écran.
- Deux tentatives automatiques de reprise de la liaison WebRTC par nouvelle négociation ICE en cas de coupure persistante, suivies d’une relance manuelle. Une fermeture volontaire est signalée aux invités encore connectés. Pour distinguer la fermeture d’une expiration, le serveur conserve temporairement les empreintes des jetons concernés. Elles expirent au bout de deux minutes et sont purgées à la requête suivante.

- Signalisation par POST JSON sur la route applicative `/api` (Apache mod_rewrite), polling séquentiel, candidates ICE, expiration des salons après 4 h, purge opportuniste des invités inactifs après 120 s et des signaux après 180 s. Le départ volontaire de l’organisateur ferme le salon pour tous et invalide l’invitation ; son absence de signalisation pendant 120 s entraîne également la fermeture. Une actualisation ou une coupure plus courte permet de reprendre la session avec le jeton précédent.
- STUN/TURN configurable, aucun service tiers par défaut. Sans STUN, les connexions sur des réseaux distincts sont souvent impossibles ; même avec STUN un TURN est parfois nécessaire.

## Installation

L’assistant en ligne de commande configure une nouvelle instance sans compte tiers imposé :

```sh
php tools/install.php /chemin/prive/visio https://visio.example.org --interactive
```

Choisir local/direct, STUN seul, Coturn (TURN REST), TURN existant ou Cloudflare facultatif. L’assistant demande la capacité (4 par défaut), les URL et, si nécessaire, les secrets via saisie non affichée sur terminal. Il ne remplace jamais une configuration existante. Il ne crée ni serveur TURN ni abonnement, et ne vérifie pas à lui seul le transit média. Sans `--interactive`, installation locale/directe et capacité 4, comme auparavant. Pour une instance existante, modifier uniquement sa configuration privée après sauvegarde. Ne jamais déposer ces fichiers dans un DocumentRoot.

1. Cloner le dépôt dans un répertoire privé (par exemple ~/apps/dendrila-visio), définir le DocumentRoot sur son sous-répertoire public/ ou ne synchroniser que public/ vers le DocumentRoot existant. Ne jamais publier le dépôt complet, private/, .git ou les tests. Préserver la configuration ACME existante.
2. Copier private/config.example.php vers private/config.php. Configurer l'origine HTTPS exacte, un hash de code organisateur fort obtenu avec password_hash et un secret aléatoire de 32 octets minimum pour rate_secret. Garder la configuration et la base SQLite hors de tous les DocumentRoots ; droits 600 pour les fichiers privés et 700 pour le dossier. Si public/ est copié ailleurs, configurer DENDRILA_VISIO_CONFIG dans l'environnement PHP/Apache vers le fichier privé absolu. Ne pas ajouter de secret au dépôt.
3. Vérifier PDO SQLite, la transmission de l'en-tête Authorization et les directives Apache (mod_rewrite, .htaccess autorisé). Le client appelle `/api`, réécrit en interne vers `api.php` sans modifier la méthode, le contenu ni l'authentification. Un GET anonyme retourne 405 JSON et un POST poll anonyme 401 JSON. Un WAF peut toujours refuser un POST légitime : ne pas désactiver les protections générales et ne pas assimiler un refus du frontal à une validation applicative. Tester que private/config.php et la base sont inaccessibles via HTTP. Vérifier HTTPS/SNI, le renouvellement existant, les assets et le marqueur de version.
4. Si nécessaire, configurer un STUN et un TURN de confiance dans ice_servers selon RTCPeerConnection. Aucun TURN n'est installé par cette application. Pour un déploiement public durable, préférer des identifiants TURN temporaires ; une configuration statique doit être considérée comme connue par les invités.
5. Pour les mises à jour, voir [le guide de déploiement générique](docs/deployment.md). Ne déployer que `public/`, préserver le stockage et la configuration privés ainsi que `.well-known/acme-challenge`. Faire un essai à deux appareils sur réseaux distincts avant ouverture.

## Relais indépendant avec Coturn

Configurer Coturn sur une machine adaptée, avec authentification `use-auth-secret` et `static-auth-secret`, sans accès anonyme ; limiter la bande passante, les destinations de relais et les allocations, protéger les certificats et surveiller les ressources. Dans la configuration PHP privée, définir `turn_provider` à `coturn`, `coturn.urls` aux URL TURN/TURNS et `coturn.shared_secret` au secret partagé (au moins 32 caractères). Le backend génère un identifiant horodaté et un HMAC-SHA1 encodé en base64, valables 5 h, à chaque entrée autorisée. Le secret permanent ne quitte pas les serveurs. Ce mode n'effectue aucun appel à Cloudflare. Voir la [documentation Coturn](https://github.com/coturn/coturn/wiki/turnserver). Pour un TURN existant sans REST, `turn_provider => 'none'` et `ice_servers` acceptent les paramètres WebRTC ; des identifiants statiques sont visibles des invités, à limiter et renouveler.

## Relais Cloudflare TURN facultatif

Le relais géré peut être activé sans modifier le code : créer un fichier `cloudflare-turn.json` **hors webroot**, à côté du vrai `config.php`, en mode 600, contenant les champs `key_id` et `secret` d’une clé TURN créée dans Cloudflare Realtime. Ne jamais placer ces valeurs dans Git, le JavaScript, les captures ou les logs. Supprimer le fichier désactive immédiatement la génération de nouveaux identifiants. Le service peut être facturé au-delà de sa franchise ; vérifier les conditions avant activation. Aucune clé et aucun relais géré ne sont activés par défaut.

À chaque entrée validée, le serveur PHP (extension cURL requise) demande des identifiants temporaires valables cinq heures, après avoir terminé la transaction SQLite. Seuls ces identifiants et les URL TURN autorisées sont transmis au navigateur ; la clé permanente reste privée. Les transports UDP, TCP et TLS sur 443 sont proposés selon les réponses du fournisseur. En cas d'échec, l'application conserve les serveurs ICE configurés et signale l'indisponibilité du relais. Aucune requête au fournisseur lors du polling. Les invités possédant le lien obtiennent des identifiants temporaires : contrôler le partage des invitations et la consommation du compte. Référence : https://developers.cloudflare.com/realtime/turn/generate-credentials/ .

La vidéo distante est lue indépendamment du son distant : un blocage de la lecture sonore n’empêche pas l’image de s’afficher. Une action « Activer le son » (ou « Activer la lecture » si nécessaire) est proposée au-dessus des vignettes. Les pistes audio restent analysées sans sortie locale du microphone. La capture du micro demande explicitement l’annulation d’écho, la réduction du bruit et le gain automatique si le navigateur les prend en charge. Pour tester dans une même pièce, utiliser des écouteurs ou un seul haut-parleur/micro actif : le traitement audio ne peut pas garantir l’élimination du larsen entre deux appareils. Le partage d’écran dépend de getDisplayMedia ; Chrome et Firefox sur Android ne fournissent pas cette fonction web. Utiliser un navigateur compatible sur ordinateur. Le partage actuel transmet l’image de l’écran, pas son audio système.

## Diagnostic et reprise vidéo

Inspiré des mécanismes de gestion des flux et de réinitialisation des lecteurs de Galène (static/protocol.js, static/galene.js, licence MIT ; architecture ici distincte, sans serveur SFU). Les émetteurs sont associés à un MediaStream stable, chaque lecteur reçoit une piste dans un flux non vide, et une reprise du lecteur est tentée si le flux distant actif reste sans affichage, y compris si le compteur de décodage ne progresse pas. Les tentatives sont espacées et bornées à deux par épisode ; la relance manuelle reste disponible. Les boutons micro et caméra signalent leur état par un libellé et une couleur (rouge à l’arrêt, vert en activité). Un canal WebRTC supplémentaire entre participants communique uniquement l'état caméra et le nombre d'images encodées, ainsi qu'un booléen d'erreur d'envoi. Le panneau replié « Problème d’image ? » affiche localement des compteurs agrégés et permet de relancer les lecteurs sans quitter le salon. Aucun journal serveur, IP, SDP, identifiant de session ou secret n'est ajouté. Les statistiques non disponibles sont indiquées n.d. Les anciennes versions restent compatibles avec le canal de chat et les flux streamless.

## Tests

Exécuter python3 tests/smoke.py (lance un PHP local et teste l'API sur une base temporaire), php -l public/api.php, node --check public/app.js. Le serveur PHP de test utilise `tests/router.php` pour reproduire la route Apache, sans inclure ce fichier dans le webroot. La CI exécute ces vérifications et un essai Chromium automatisé avec deux navigateurs, caméra/micro simulés, chat WebRTC et contrôles de débordement à six largeurs. Les captures des écrans d'accueil et de réunion sont conservées sept jours dans les artefacts CI. Un test WebRTC avec appareils et réseaux distincts, un audit sécurité et un contrôle visuel live restent indispensables avant utilisation réelle.

## Limites alpha

Maillage limité à 8 par garde-fou, 4 recommandé et par défaut ; au-delà de 4, grille étendue et vue orateur avec vignettes sous l’image, plafonds d'encodage best-effort par flux (300 kbit/s caméra, 550 kbit/s partage). Les tests à 8 vérifient la capacité et la disposition avec participants API simulés, pas huit flux réels. Pas de SFU, pas de salle d'attente ni de récupération du code organisateur. Les invitations sont des secrets partageables ; toute personne qui possède le lien peut rejoindre le salon s'il reste de la place et que les entrées sont ouvertes. Seul un départ d’invité laisse le salon ouvert. L’organisateur termine la réunion pour tous en quittant ou en fermant le salon ; en cas de fermeture du navigateur ou de perte de connexion, le salon est fermé au premier appel API après 120 s sans activité de l’organisateur. Les clients interrompent aussi leurs flux après 120 s sans réponse de signalisation. Le lien d’invitation est alors invalidé. La purge physique du SQLite dépend des requêtes suivantes et une maintenance périodique est recommandée. Les adresses ICE/SDP sont temporairement visibles par le serveur et les navigateurs participants. WebRTC chiffre les flux en transit, sans authentification cryptographique indépendante du serveur ; ne pas présenter cette version comme une solution pour communications à haut risque. Pas de garantie de compatibilité tous réseaux.

Pour un test local avec Coturn, démarrer une instance de test et lancer `VISIO_TEST_ICE_SERVERS='[{"urls":"turn:127.0.0.1:3478","username":"test","credential":"test"}]' node tests/browser.mjs`. Le test force alors le passage par le relais et vérifie que les routes sélectionnées sont de type `relay`. Les identifiants ci-dessus servent uniquement à une instance de test isolée.

## Feuille de route avant diffusion stable

- Vérifier les échanges audio/vidéo sur appareils physiques et réseaux distincts, y compris TURN forcé, reconnexion ICE et codecs mobiles ; proposer un test de connectivité autonome dans l'assistant.
- Finaliser l’installation guidée (vérifications serveur, test TURN authentifié, mise à niveau sans écrasement) et les documentations de maintenance, sauvegarde/purge, rotation des clés et déploiement générique.
- Valider les performances de 6 à 8 participants réels sur mobile et PC ; adapter qualité et débit à la bande passante, CPU et pertes. Ne pas augmenter le défaut avant ces tests.
- Étudier 10–12 participants seulement après mesures ; un SFU facultatif pour les grandes réunions, sans imposer de serveur permanent pour les petites.
- Audit sécurité et confidentialité indépendant et compatibilité multi-navigateurs avant une version stable. Le code publié en alpha ne constitue pas une garantie de sécurité ou de conformité réglementaire.

## Déploiement et exploitation

Dendrila Visio est indépendant de l'hébergeur : chaque opérateur administre sa propre instance, conserve sa configuration et son stockage en dehors du webroot, et choisit ses éventuels relais. Les scripts propres à une instance ne font pas partie de cette distribution. Voir [le guide de déploiement](docs/deployment.md).

## Licence et contributions

Copyright © 2026 les contributeurs de Dendrila Visio. Dendrila Visio est distribué sous la licence [GNU AGPL version 3 ou ultérieure](LICENSE), identifiant SPDX `AGPL-3.0-or-later`. La licence MIT de Galène et son attribution sont conservées dans [NOTICE.md](NOTICE.md). Les outils de développement et les services externes restent soumis à leurs propres licences et conditions.

Les contributions sont bienvenues via les issues et pull requests, sous la même licence. Utilisez des données fictives dans les exemples et les tests. Ne publiez ni identifiants, ni invitations réelles, ni journaux contenant des données personnelles. Pour les vulnérabilités, suivez [SECURITY.md](SECURITY.md).

Si vous exploitez une instance modifiée accessible sur un réseau, proposez aux utilisateurs le code source correspondant à la version réellement exécutée, conformément à l'article 13 de l'AGPL. Adaptez au besoin le lien « Code source » de l'interface : il doit mener au code correspondant, y compris vos modifications, et non uniquement à l'amont non modifié.

### Programmer une réunion et enregistrer localement

À la création, cochez « Programmer une réunion », renseignez le titre et la date
dans le fuseau local du navigateur. Le lien participant peut être transmis
immédiatement (copie, client de messagerie ou fichier calendrier ICS). Conservez
le lien privé organisateur séparément : il permet d'ouvrir la réunion dès 15
minutes avant le rendez-vous, et ne doit jamais être transmis aux invités.
L'invitation reste en attente jusqu'à l'ouverture et expire si elle n'est pas
utilisée dans les 24 heures suivant le rendez-vous. La page d'attente affiche
la date dans le fuseau local, permet de tester caméra, micro et sortie audio
sans transmettre de flux, et actualise l'état toutes les 15 secondes. Chaque invité peut télécharger un fichier ICS depuis la page d'attente (compatible Apple Calendrier et autres agendas). Le fichier reprend son lien personnel ; ne le transmettez pas à une autre personne.

Facultativement, indiquez une adresse e-mail par invité (dans la limite de
capacité du salon, organisateur compris). Aucun courriel ne part automatiquement :
sélectionnez les destinataires, personnalisez l'objet et le texte, puis cliquez
sur Envoyer. Chaque destinataire reçoit le lien commun et un code individuel
de 32 caractères à saisir, que l'organisateur ne voit jamais. L’organisateur peut aussi copier un lien individuel par invité, sans envoi de courriel : ce lien est personnel et permet l’accès sans saisie du code. Un même invité ne peut pas ouvrir deux sessions simultanément, qu’il utilise son lien ou son code. Le lien seul ne permet alors
pas d'entrer. Les codes sont conservés sous forme de hachages, réutilisables
après déconnexion mais pas simultanément par deux sessions. Les adresses sont conservées dans le stockage privé jusqu'à l'ouverture ou
l'expiration de la réunion pour permettre les envois différés. Sans adresses, le lien commun reste
valable seul, comme auparavant.

L'envoi utilise PHP mail() et la configuration de messagerie de l'hébergeur.
Configurez une adresse expéditrice autorisée dans `invitation_from` (par défaut
visio@nom-du-serveur), avec SPF/DKIM adaptés. Un envoi accepté par mail() ne
garantit pas la livraison. Le récapitulatif privé permet de réessayer les envois
non confirmés ; le lien organisateur permet de retrouver la liste avant l'ouverture. Le réglage `send_invitation_mail` à false
désactive l'envoi serveur ; aucun code ne sera affiché en remplacement. Une fois ouverte, la réunion suit les règles
habituelles de fermeture et de durée maximale.

L'organisateur peut aussi autoriser l'enregistrement local à la création,
y compris pour une réunion programmée. Cette option est désactivée par défaut.
Chaque participant compatible peut démarrer et arrêter sa propre capture après
avoir informé les autres et obtenu leur accord. Le salon affiche qui enregistre.
Les flux reçus (selon la qualité de connexion choisie), le micro local et les
images disponibles, partage d'écran compris, sont composés dans le navigateur.
Le fichier WebM ou MP4 selon le navigateur est proposé à l'arrêt ou à la
fermeture du salon. Il n'est jamais envoyé au serveur. Une copie est conservée
dans l'historique « Mes enregistrements » (IndexedDB, isolé par origine et
appareil) ; le téléchargement et la suppression restent disponibles après
rechargement. Un lien de secours reste disponible tant que la page ouverte
conserve le fichier si le stockage échoue. Exportez les enregistrements
importants : le navigateur ou Android peuvent effacer les données locales,
et la désinstallation ou la réinitialisation du coffre les supprime. Sur Android, sélectionner
un emplacement dans le sélecteur de fichiers puis attendre la confirmation
de l'application. Le message de finalisation indique si un fichier non vide est
prêt. La CSP autorise la lecture des URL blob locales par le client Android,
sans autoriser de nouvelle origine réseau. La capture utilise de la
mémoire locale et s'arrête à environ 500 Mio ; évitez de fermer l'onglet ou
de mettre la page en arrière-plan pendant la capture. L'interdiction de
l'enregistrement intégré ne bloque pas les outils externes de capture.

Pour une instance qui demande aussi un identifiant organisateur, définir
`organizer_identifier` dans le fichier de configuration privé. À l'installation,
la variable d'environnement `DENDRILA_VISIO_ORGANIZER_IDENTIFIER` permet de
renseigner cet identifiant (adresse e-mail) sans changer la procédure de
création du code secret. L'identifiant reste facultatif sur les instances
existantes non configurées ; les invités n'ont toujours aucun compte.

### Récupération du code organisateur

Si `organizer_identifier` est une adresse e-mail valide, le lien « Identifiant
ou code organisateur oublié ? » permet de demander un lien de réinitialisation
à cette adresse. Le lien expire après 30 minutes ; il est à usage unique et
les demandes sont limitées. Les réponses publiques ne révèlent pas l'identifiant.
Le nouveau mot de passe est haché dans la base privée. Une modification manuelle
de l'identifiant ou du hachage dans le fichier de configuration invalide les
réinitialisations précédentes et redonne priorité à la configuration.

### Associer Dendrila Visio Android
Sur la page d’accueil de l’instance, ouvrez « Espace organisateur », connectez-vous et choisissez « Appareils Android ». Le code généré est valable dix minutes et ne peut être échangé qu’une fois. Dans l’APK, ajoutez l’adresse HTTPS et renseignez ce code. Chaque autorisation est révocable depuis le site ; un changement du code organisateur révoque les associations. Les seules autorisations accordées à l’appareil sont la création et la programmation de réunions. Aucun mot de passe organisateur n’est transféré à l’APK par synchronisation.

### Origine des réunions programmées

Dans **Mes réunions prévues**, l’organisateur voit la date de création et le mode d’accès utilisé : appareil Android associé, WebView Android détectée ou connexion par code organisateur. Les anciennes réunions n’ont pas de provenance connue. La trace serveur est conservée tant que la réunion reste programmée, puis supprimée si elle date de plus de 30 jours. Elle contient uniquement les dates, le type d’accès et une empreinte HMAC du titre et de la date programmée, sans mot de passe, jeton, identifiant d’appareil, IP, titre en clair, e-mail ni code d’invitation. L’association entre une réunion programmée et cette trace est automatiquement supprimée lorsque la réunion quitte la programmation. La détection de WebView est indicative, jamais une autorisation.


## Mode interview (enregistrement local avec avatar)

Organisateur uniquement, salon à deux, enregistrement autorisé. Ouvrir « Mode interview », cocher le remplacement de l'image, sélectionner un avatar PNG/JPEG/WebP (ou utiliser le portrait préconfiguré par l'instance), choisir les deux noms et le titre du média, puis démarrer l'enregistrement avec l'accord de l'invité. Le flux WebRTC envoyé reste inchangé : l'invité voit la véritable caméra. Le canevas d'enregistrement séparé utilise uniquement l'avatar fixe, la caméra de l'invité et les deux pistes audio. Le partage d'écran local est bloqué pendant la capture ; si la composition du salon change ou que l'invité signale un partage d'écran, la capture s'arrête. Ne pas partager d'écran pendant une interview ; le mode ne peut pas empêcher l'invité de filmer ou de diffuser ce qu'il voit. La voix et les autres éléments d'identification ne sont pas anonymisés.

Utiliser un ordinateur, garder la page au premier plan, tester les deux voix et la caméra, et faire un essai d'une heure avant un rendez-vous. La capture 720p (900 kbit/s vidéo) vise environ une heure sous la limite de 500 Mio ; la capture 1080p (1,2 Mbit/s vidéo) vise 45 minutes. Les tailles réelles varient selon le navigateur ; avertissement à 420 Mio, arrêt à 500 Mio. Comme les enregistrements ordinaires, le fichier est conservé dans l'historique local à la finalisation et proposé au téléchargement ; un crash avant finalisation peut faire perdre l'enregistrement. Sauvegarder la copie téléchargée et la vérifier avant diffusion. Aucun fichier n'est envoyé au serveur.

Sur Linux, utiliser `python3 tools/export-interview.py entree.webm sortie.mp4` (FFmpeg requis) pour un export H.264/AAC compatible avec les plateformes vidéo, normalisation de volume et suppression des métadonnées globales. Options `--start 15 --end 2700` pour couper selon des minutages explicitement choisis ; aucun envoi, aucun écrasement du fichier original. Le résultat doit être relu intégralement avant publication.
