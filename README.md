# esign-web — signer ses propres IPA depuis le navigateur

Une interface web + un petit serveur Node qui appelle [zsign](https://github.com/zhlynn/zsign)
pour signer un `.ipa` avec **ton** certificat Apple, puis génère le lien d'installation OTA
(`itms-services://`) à ouvrir dans Safari sur l'iPhone.

À utiliser avec tes propres apps et ton propre compte développeur Apple.

## Ce qu'il te faut

- Un compte Apple Developer (gratuit : certificats valables 7 jours ; payant : 1 an).
- Un certificat de développement ou de distribution exporté en `.p12`, avec son mot de passe.
- Un profil `.mobileprovision` qui contient l'UDID de ton iPhone et correspond à l'identifiant de bundle de l'app.
- Un serveur accessible en **HTTPS avec un certificat valide** : iOS refuse l'installation OTA sinon.
  Le plus simple : un petit VPS avec Caddy, ou un tunnel Cloudflare.

## Lancer avec Docker

```bash
docker build -t esign-web .
docker run -d -p 3000:3000 \
  -e BASE_URL=https://signature.mondomaine.fr \
  -e ACCESS_TOKEN=un-code-secret \
  -e TTL_MINUTES=60 \
  esign-web
```

Puis place un proxy HTTPS devant (par ex. Caddy : `signature.mondomaine.fr { reverse_proxy localhost:3000 }`).

## Lancer sans Docker

1. Compile zsign (voir le README du dépôt, les étapes peuvent varier selon la version) et mets le binaire dans le PATH,
   ou indique son chemin avec `ZSIGN_PATH`.
2. `npm install && BASE_URL=https://... npm start`

## Variables d'environnement

| Variable | Rôle | Défaut |
|---|---|---|
| `BASE_URL` | Adresse publique HTTPS du site (sert aux liens d'installation) | `http://localhost:3000` |
| `ACCESS_TOKEN` | Code d'accès demandé dans « Options » (fortement conseillé si le site est public) | aucun |
| `TTL_MINUTES` | Durée de conservation de l'IPA signé | 60 |
| `MAX_IPA_MB` | Taille maximale d'un fichier envoyé | 500 |
| `ZSIGN_PATH` | Chemin du binaire zsign | `zsign` |

## Confidentialité

Le `.p12`, le profil et l'IPA d'origine sont supprimés dès la fin de la signature (réussie ou non).
Seul l'IPA signé et son manifeste restent, sous une adresse aléatoire, jusqu'à expiration.
Le mot de passe du certificat est transmis à zsign en argument : héberge ça sur une machine que tu es seul à utiliser.

## Limites

- Un certificat gratuit expire au bout de 7 jours : l'app cessera alors de s'ouvrir et il faudra la re-signer.
- Pas de gestion de comptes : un seul code d'accès partagé.
