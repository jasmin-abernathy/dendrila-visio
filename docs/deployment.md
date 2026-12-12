# Déployer et mettre à jour Dendrila Visio

Cette documentation ne dépend d'aucun compte d'hébergement particulier.

## Archive d'installation

La [page des versions](https://github.com/jasmin-abernathy/dendrila-visio/releases) fournit un ZIP dédié et son fichier `SHA256SUMS.txt`. Vérifiez l'intégrité avec `sha256sum -c SHA256SUMS.txt` dans le dossier contenant le ZIP. Extrayez l'archive dans un dossier non public ; seul `public/` doit être servi par le serveur web. `VERSION.txt` identifie le commit source exact. N'écrasez jamais la configuration ou le stockage d'une installation existante.

## Installation initiale

1. Prévoir PHP 8.1+ avec PDO SQLite, HTTPS, un serveur web capable de transmettre Authorization et de réécrire la route /api vers api.php. L'extension cURL n'est requise que pour le relais Cloudflare facultatif.
2. Cloner le dépôt dans un emplacement non public. Vérifier la révision et la licence. Exécuter `php tools/install.php /chemin/prive/visio https://visio.example.org --interactive` pour créer les secrets localement. Le répertoire privé doit être hors de tous les DocumentRoots ; droits 700 sur le répertoire et 600 sur les fichiers. Ne pas copier le répertoire `private/` dans le webroot.
3. Configurer le DocumentRoot vers `public/` ou copier exclusivement ses fichiers dans le DocumentRoot. Définir `DENDRILA_VISIO_CONFIG` dans l'environnement du serveur vers le fichier de configuration privé absolu. Sur Apache, vérifier les directives de `public/.htaccess`.
4. Vérifier que les fichiers privés et .git sont inaccessibles via HTTP. Effectuer un GET anonyme /api (405 JSON) et un POST anonyme `{"action":"poll","ack":0}` avec Content-Type application/json et l'Origin exacte (401 JSON). Ne jamais affaiblir globalement la sécurité pour contourner un filtre d'hébergeur.
5. Valider les connexions réelles entre deux réseaux distincts. Configurer un relais TURN de confiance si nécessaire, en suivant le README. Quatre participants recommandés, cinq à huit expérimentaux.

## Mises à jour

- Sélectionner une révision validée, conserver la possibilité de revenir à la version précédente et vérifier PHP/JS et les tests en environnement isolé.
- Sauvegarder la configuration et le stockage SQLite de façon cohérente, hors webroot. Ne jamais écraser les secrets ni la base avec un exemple.
- Déployer seulement les six fichiers publics : `index.html`, `app.js`, `style.css`, `api.php`, `robots.txt`, `.htaccess`. Adapter la configuration du serveur sans supprimer les fichiers de renouvellement TLS ou les chemins ACME existants.
- Comparer les assets HTTPS au code validé et vérifier les réponses JSON de l'API. Restaurer les fichiers antérieurs en cas d'échec. Ne pas assimiler un déploiement à une validation sur appareil.
- Maintenir un lien vers le code source exact de l'instance et de ses modifications, conformément à la licence AGPL. Laisser les paramètres privés, clés et scripts d'exploitation spécifiques à l'hébergeur dans un espace distinct. Le dépôt source n'a pas besoin d'accéder au serveur de production.

## Double authentification de l’organisateur

Une instance correspond à un compte organisateur. Effectuer l’inscription
depuis un terminal SSH privé et non enregistré, hors réunion, avec le même
compte système que le service. Conserver la configuration et la base hors de
toutes les racines web. Sauvegarder la configuration et la base de façon
cohérente. Vérifier la synchronisation de l’heure sur le serveur et le téléphone.

```sh
php tools/organizer-mfa.php /chemin/prive/config.php
```

Entrer la clé affichée dans une application TOTP (SHA-1, six chiffres,
30 secondes). Saisir le code de l’application dans le terminal. Conserver les
dix codes de secours hors ligne, séparément du mot de passe. Ne pas les mettre
dans une messagerie, une capture, un ticket ou le dépôt. Confirmer en saisissant
ACTIVER. L’opération ferme les réunions actives, préserve les réunions futures
et invalide les liens de récupération. Le fichier `organizer-mfa.json` est
créé à côté de la configuration en mode 0600. Attendre le prochain code.
Le fichier et la base appartiennent à cette seule instance.

Après inscription, définir `'mfa_required' => true` dans le fichier privé.
L’application demande déjà le facteur en présence du fichier, après utilisation
ou quand le mode privé est activé. Si la configuration exige le facteur et que
son fichier n’est pas lisible ou est trop permissif, l’accès est refusé.
Le processus de récupération par courriel ne déverrouille pas le second facteur.
En cas de perte du téléphone, utiliser un code de secours puis effectuer la
rotation depuis le terminal de confiance avec la même commande suivie de
`--rotate`. Cette opération émet un nouveau jeu de codes. Après perte du
fichier, refaire l’inscription sur le serveur en gardant la MFA obligatoire.
En cas de compromission, révoquer également toutes les programmations et
changer les identifiants. Contrôler les sauvegardes. Une copie du fichier
permet de produire des codes TOTP.

## Contrôle local avant activation

Avec le compte système du service, lancer cette commande après inscription
du second facteur et configuration du relais, en laissant si possible
`confidential_enabled` désactivé pendant la préparation.

```sh
DENDRILA_VISIO_CONFIG=/chemin/prive/config.php php /chemin/depot/public/api.php --check-private
```

Le contrôle lit la configuration de confiance sans ouvrir la base ni
contacter le relais. Il vérifie l’origine HTTPS, les droits des fichiers
privés, le pilote SQLite, le second facteur et les paramètres locaux de Coturn.
Le code de sortie 1 indique une erreur à corriger. Le code 0 est compatible
avec un mode encore désactivé. Il ne valide ni le secret côté relais, ni
le DNS, les certificats, le pare-feu, la tâche de purge ou les appareils.
Vérifier séparément que tous les fichiers privés sont hors des racines web
et que PHP utilise les mêmes réglages en ligne de commande et sur le site.

## Purge sans visite

Avec le même utilisateur système et le PHP CLI de l’instance, exécuter une
fois la commande ci-dessous et vérifier le code retour. Puis créer une tâche
toutes les minutes. Adapter les trois chemins absolus, sans copier de secrets
dans la crontab. Dans un panneau d’hébergement, choisir la fréquence dans
l’interface et ne saisir que la partie après les cinq étoiles.

```cron
* * * * * DENDRILA_VISIO_CONFIG=/chemin/prive/config.php /usr/bin/php /chemin/depot/public/api.php --purge >/dev/null
```

Contrôler la dernière exécution et les erreurs. Aucun point HTTP de maintenance
n’est ouvert. La purge supprime les signaux de plus de 180 secondes, les
participants inactifs depuis 120 secondes, les salons expirés ou sans
organisateur actif, les programmations expirées, les autorisations de gestion
et liens de récupération échus. Les marqueurs anti-réutilisation restent
en base. Le script respecte les échéances, avec le délai de la tâche planifiée.

## Préversion du mode privé renforcé

Cette préversion est désactivée par défaut. Elle ne doit pas être proposée comme
un outil pour communications sensibles avant validation du relais, recette sur
des appareils réels et audit indépendant.

1. Prévoir une machine de test dédiée dans l'UE avec adresse IP publique, nom DNS,
   certificat TLS et bande passante suffisante. Le relais voit l'adresse IP des
   deux navigateurs et ne doit pas partager les réseaux internes du serveur web.
2. Installer une version maintenue de Coturn provenant du système. Exemple de
   configuration **à adapter** (aucun secret ni IP réelle dans Git) :

   ```ini
   listening-port=3478
   tls-listening-port=5349
   listening-ip=ADRESSE_IP_PUBLIQUE_DU_RELAIS
   relay-ip=ADRESSE_IP_PUBLIQUE_DU_RELAIS
   realm=turn.example.org
   fingerprint
   use-auth-secret
   static-auth-secret=SECRET_A_GENERER_HORS_DEPOT
   cert=/chemin/prive/fullchain.pem
   pkey=/chemin/prive/privkey.pem
   min-port=49160
   max-port=49200
   total-quota=20
   user-quota=4
   no-cli
   no-multicast-peers
   no-tlsv1
   no-tlsv1_1
   no-stun
   denied-peer-ip=0.0.0.0-0.255.255.255
   denied-peer-ip=10.0.0.0-10.255.255.255
   denied-peer-ip=100.64.0.0-100.127.255.255
   denied-peer-ip=127.0.0.0-127.255.255.255
   denied-peer-ip=169.254.0.0-169.254.255.255
   denied-peer-ip=172.16.0.0-172.31.255.255
   denied-peer-ip=192.168.0.0-192.168.255.255
   denied-peer-ip=224.0.0.0-255.255.255.255
   denied-peer-ip=::-::1
   denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
   denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff
   denied-peer-ip=ff00::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
   ```

   Générer le secret avec `openssl rand -hex 32` dans un canal administratif
   privé. Ne pas utiliser les valeurs de test. Protéger les fichiers de
   configuration et la clé TLS ; régler les quotas et débits selon les tests.
   Appliquer également un pare-feu de sorties bloquant les réseaux privés,
   le lien-local, les plages réservées et les endpoints de métadonnées du
   fournisseur, y compris IPv6. L'exemple ne remplace pas ce pare-feu.
   Ne jamais activer `allow-loopback-peers` en production. Si NAT, régler
   external-ip selon la topologie et tester. Le service ne doit pas être un
   proxy générique accessible anonymement.

3. Pare-feu entrant : 3478 UDP/TCP, 5349 TCP, plage de relais UDP configurée,
   administration seulement depuis le réseau administratif, renouvellement
   TLS selon la méthode choisie. Les plages étroites sont adaptées aux essais
   de faible capacité, pas à un service très fréquenté.
4. Inscrire le second facteur, puis renseigner dans la configuration PHP
   **de test** la clé `private_coturn` illustrée dans `private/config.example.php`.
   Utiliser les URL TURN et TURNS et le secret du serveur de test. Laisser
   `turn_provider` inchangé pour préserver le relais classique. Une instance
   déjà sur Coturn peut omettre `private_coturn` pour utiliser le même relais.
   Activer ensuite `'confidential_enabled' => true` sur l’instance de test.
   Aucun secret ne doit apparaître dans les journaux, Git ou les invitations.
5. Exécuter les tests relatifs au mode privé, tester deux réseaux physiques
   indépendants, puis Chrome/Firefox/Safari sur PC et Android/iOS. Vérifier
   dans les statistiques WebRTC que les deux candidats sélectionnés sont
   relayés, que les empreintes sont identiques et que la caméra, le micro,
   les données et l'enregistrement restent inaccessibles avant validation.
   Répéter avec un relais éteint, une invitation déjà consommée, une
   empreinte erronée, et une interruption réseau. Aucune dégradation vers
   une connexion directe ne doit être possible. Une configuration
   syntaxiquement valide ne prouve pas que le relais est accessible.
6. Sur la signalisation et le relais, désactiver toute télémétrie tierce ;
   supprimer les traces détaillées d'IP, demande et SDP ; conserver seulement
   les incidents strictement nécessaires, avec politique de rétention
   décidée et documentée. Vérifier les accès des prestataires et backups.
   Activer la purge CLI décrite ci-dessus. Secure-delete ne garantit pas
   l’effacement physique des sauvegardes, journaux SQLite et SSD.
7. Contrôler les mises à jour, secrets, certificats et quotas. Pour suspendre
   le mode, remettre `confidential_enabled => false` ; les nouveaux salons
   privés sont refusés et le prochain poll des salons privés actifs échoue.

Références : [RFC 8827 – WebRTC Security Architecture](https://www.rfc-editor.org/rfc/rfc8827.html),
[configuration Coturn](https://github.com/coturn/coturn/blob/master/examples/etc/turnserver.conf).

### Critères de passage en production

Rapport indépendant sans anomalie critique/haute non corrigée ; revue des
menaces, de l'authentification des interlocuteurs et du déploiement HTTPS ;
tests interopérabilité et absence de fuite IP ; preuve de suppression et
rétention ; plan de réaction aux incidents et procédure de mise à jour.
Aucun résultat d'audit ou de test de production ne doit être présumé.

Le mode ne fournit aucune certification, ne protège pas un terminal compromis
et ne rend pas impossible la capture externe d'une conversation. Le serveur
de signalisation voit les noms déclarés, heures et informations réseau ;
un relais privé voit les IP et les volumes ; le serveur web fournit le JS.
Un serveur web compromis peut donc distribuer un client altéré. Le mode ne
garantit pas l'anonymat ni la résistance à cet attaquant. Le niveau requis pour
sources journalistiques menacées ou communications à risque élevé impose une
solution éprouvée et une expertise adaptée.
