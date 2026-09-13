# ERD Fideleo

- fideleo-erd-complet.mmd : toutes les tables et toutes les FK, format Mermaid.
- data-model.json : dictionnaire logique exact, types, nullable, références et contraintes.
- diagrams/*.svg : rendu vectoriel Graphviz ; FK tenant_id communes omises visuellement et documentées.
- Fideleo_ERD.html dans le dossier de livraison : version hors ligne avec navigation, zoom et dictionnaire.

Le modèle est une proposition d’architecture complète de V1, pas un SQL de migration prêt pour production. Les cardinalités des FK peuvent être resserrées par les index UNIQUE et partiels documentés. Appliquer toutes les contraintes composites tenant et les contrôles transactionnels.
