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
