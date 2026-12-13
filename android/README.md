# Dendrila Visio — Android (test)

Android 8+ (API 26), application native générique pour instances HTTPS autonomes. Aucun serveur central ni instance préconfigurée. Interface de réunion chargée directement depuis l'instance choisie. Les champs organisateur facultatifs sont remplis à l’ouverture (ou avec le bouton « Mes accès ») (sans soumission automatique) uniquement sur la page d'accueil HTTPS enregistrée. Les liens d'invitation reconnus sont ceux d'une instance enregistrée.

Le coffre local contient les profils, y compris les codes organisateur. AES-256-GCM avec nonce aléatoire par enregistrement, clé dérivée du mot de passe local par PBKDF2-HMAC-SHA256 (600 000 itérations, sel aléatoire). Le mot de passe n'est pas transmis à l'instance. Aucun mot de passe prédéfini, sauvegarde Android désactivée, captures du coffre bloquées. Le verrouillage ferme une réunion. Le coffre reste ouvert pendant les réunions ; en dehors d'une instance il se verrouille au retour après 5 minutes en arrière-plan. La réinitialisation efface les profils, sans agir sur les serveurs. Ce coffre ne constitue pas un audit de sécurité des communications WebRTC.

Caméra et microphone : accès soumis au consentement Android et à la confirmation de l'origine HTTPS. Les liens externes ne sont ouverts qu'après confirmation. Les téléchargements blob (agenda ou enregistrement) passent par le sélecteur de fichiers Android ; compatibilité à confirmer sur appareil. Le partage d'écran dépend de WebView et n'est pas ajouté nativement. Les appels en arrière-plan ne sont pas garantis.

## Compiler
JDK 17 ou 21, Android SDK platform 35 et build-tools 35.0.0 :
`bash android/build.sh`. Le script teste la cryptographie et les URL, compile, vérifie la signature et produit `android/out/dendrila-visio.apk`.

Sans variables de signature, le script signe avec une clé de test éphémère : une future APK signée avec une autre clé ne pourra pas mettre à jour cette installation en place. Pour une distribution pérenne, utiliser un keystore stable privé (variables DENDRILA_KEYSTORE, DENDRILA_KEY_ALIAS, DENDRILA_KEY_PASSWORD, DENDRILA_STORE_PASSWORD). Ne jamais publier le keystore ni les secrets.

## Publication automatique
La première publication reprend à l’identique l’APK 0.1.0 vérifiée et déjà compilée. Les suivantes compilent les fichiers Android modifiés sur main, vérifient la signature de test et le SHA-256, puis publient une préversion GitHub distincte avec un numéro de build croissant. La [page Android du catalogue](https://app.lepotager.org/projets/dendrila-visio/#android) sélectionne la dernière APK publiée. Aucun secret de signature permanente n’est configuré : une nouvelle compilation peut nécessiter une désinstallation, qui efface les profils locaux.

## Synchronisation avec une instance compatible
Sur le site web, ouvrez « Espace organisateur », connectez-vous et choisissez « Appareils Android ». Générez le code à usage unique (10 minutes), puis dans l’APK ajoutez ou modifiez l’instance et saisissez ce code. L’échange HTTPS enregistre une autorisation d’appareil distincte du mot de passe organisateur, dans le coffre local. Elle permet de créer et programmer les réunions, pas de gérer les associations. Vous pouvez révoquer chaque appareil depuis le site ; un changement ou une récupération du mot de passe révoque toutes les associations. Les anciennes instances acceptent toujours les accès classiques.
