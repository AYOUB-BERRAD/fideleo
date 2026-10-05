# ADR-009 — Exception locale FID-49

**Statut : accepté pour ce seul périmètre — décision Mahir du 5 octobre 2026.**

L'utilisateur a autorisé composition, approbation, planification et préparation durable
internes, tout en interdisant hébergement, activation payante et envois externes, puis a
explicitement demandé « ok continu le dev ». L'environnement de développement existant
est autorisé ; son forfait n'est pas connu et aucune gratuité n'est affirmée. Toute action
de paiement/facturation doit être signalée avant exécution. Aucun nouveau credential,
abonnement, achat, dépassement de quota, déploiement ou publication n'est autorisé.

Cette décision remplace uniquement le verrou général « moteur Campaign » de FID-41
pour FID-49. [ADR-009](adr-009.md) reste **Proposé** pour fournisseur, livraison,
quotas/heures silencieuses, push, automations et avis. Aucun changement Confluence.

Le moteur prépare une campagne approuvée à son échéance dans PostgreSQL, sans adaptateur
d'envoi. `PREPARED` signifie « prête, livraison non configurée », jamais envoyée/délivrée.
Le consentement EMAIL, les permissions et le lifecycle sont recontrôlés lors de cette
préparation. Une future livraison FID-50 devra les revérifier juste avant l'effet externe ;
aucun snapshot ou statut préparé ne constitue une autorisation d'envoi.

Les versions de contenu et de segment sont figées ; modifier un brouillon invalide son
approbation et sa programmation. L'audience est sélectionnée sur un snapshot cohérent à
l'approbation, sans copier d'email. Les identifiants internes restent pseudonymes et sont
retirés lors d'une fermeture/effacement. Marketing conserve ses plafonds d'information
FID-47, sans destinataire nominatif ni décompte des consentements autorisant une inférence.

Réexamen : fournisseur/livraison réelle, extension de canal, de rôle ou de conservation.
Les critères d'envoi réel et la recette WorkOS réelle restent hors de cette livraison locale.
