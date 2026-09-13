# Handoff Codex — Fideleo

Lire `README.md`, `docs/12-handoff.md`, `docs/codex/README.md` puis le fichier
`docs/codex/tasks/FID-XX.md` correspondant au ticket de la branche active lorsqu'il existe.
Continuer L0, puis L1 à L7 dans l'ordre des dépendances de `backlog.json`, sans charger ce fichier en
entier sauf besoin explicite.

Après une interruption, une nouvelle session ou un compactage, reconstruire d'abord l'état réel avec
Git et le fichier de tâche courant avant de poursuivre. Git, le code, les migrations et les tests font
foi pour l'implémentation ; Jira fait foi pour le besoin ; les ADR acceptés font foi pour les choix
structurants.

Ne jamais réécrire les décisions utilisateur. Les ADR proposés doivent être acceptés avant les choix
structurants correspondants. Le dépôt n'est pas une preuve qu'une fonctionnalité V1 est livrée : ne
présenter que les capacités réellement implémentées et testées. Vérifier les accès et l'état Git avant
publication. Ne pas inventer de clés Jira. Réutiliser `confluence-publication.json` pour mettre à jour
les pages au lieu de les recréer.
