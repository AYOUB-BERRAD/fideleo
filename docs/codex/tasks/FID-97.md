# FID-97 — Caisse toujours activée depuis un lien externe

## Goal

Un caissier qui ouvre `/caisse` depuis WhatsApp retrouve sa caisse, sans nouveau code d'activation.

## Scope

- Cookie `fideleo_terminal` en SameSite=Lax. Avec Strict, le navigateur ne l'envoyait pas quand on
  arrivait d'un autre site. Une requête POST venant d'un autre site ne l'envoie toujours pas, et les
  routes de la caisse qui écrivent sont toutes en POST.
- « Oublier cette caisse » redirige par une adresse relative, donc sur le même hôte.
- Limite : une caisse déjà activée garde l'ancien réglage jusqu'à sa prochaine activation.

## Dependencies

- Jira : FID-97. ADR-015 inchangé (il ne fixe pas SameSite).

## Verification

- Tests unitaires des cookies d'activation et de sortie.
