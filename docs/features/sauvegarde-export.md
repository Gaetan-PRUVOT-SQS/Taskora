# Sauvegarde, export et journal

## Règles métier

| ID | Règle |
|---|---|
| BR-BKP-01 | Un tableau au format portable s’exporte et se réimporte avec ses cartes, listes, libellés, commentaires et pièces jointes. Les droits et comptes ne sont jamais importés. |
| BR-BKP-02 | Le backup complet de l'instance est réservé à son administrateur. |
| BR-BKP-03 | Le journal d'activité garde l'ordre et l'auteur des actions. |

Le format JSON `taskora-board-v2` conserve le contenu et reconstruit les identifiants. Les commentaires et attributions d’autres comptes restent marqués comme historiques, sans leur donner accès. La copie n’importe ni membres, ni invitations, ni journal d’activité. Les exports v1 restent lisibles ; l’interface avertit si leurs fichiers joints n’étaient pas incorporés.

Un fichier portable est limité à 3 Mio et 5 000 entités. Si la limite est dépassée ou un fichier joint ne peut être lu, l’export échoue explicitement. Les archives d’instance conservent les chemins longs selon le format POSIX PAX.

## Critères d'acceptation

| ID | Règle | Étant donné / Quand / Alors |
|---|---|---|
| AC-BKP-01 | BR-BKP-01 | Export puis import recrée le tableau au nom de l'importateur. |
| AC-BKP-02 | BR-BKP-01 | Un fichier minimal reçoit les valeurs par défaut. |
| AC-BKP-03 | BR-BKP-01 | Sans colonnes, les 4 colonnes standard sont créées. |
| AC-BKP-04 | BR-BKP-01 | Sans titre l'import est refusé ; un tableau inconnu ne s'exporte pas. |
| AC-BKP-05 | BR-BKP-03 | Le journal garde l'ordre, l'auteur et survit à un contenu illisible. |
| AC-BKP-06 | BR-BKP-02 | Sans droit d'administrateur, le backup répond 401 ou 403 et le bouton est masqué. |
| AC-BKP-07 | BR-BKP-01 | L’import v1 restaure le contenu lisible et signale les fichiers joints absents. |
| AC-BKP-08 | BR-BKP-01 | Un fichier joint v2 invalide est refusé sans créer le tableau. |
| AC-BKP-09 | BR-BKP-01 | Un export trop volumineux ou avec un fichier manquant échoue explicitement. |
| AC-BKP-UI-01 | BR-BKP-01 | Un backup ou un import refusé affiche un message par défaut. |
