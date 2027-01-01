-- FID-112 (ADR-017 §8) : prix décidés par ayoub le 1er janvier 2027, alignés sur Fidelix.
-- Une offre ou un réglage déjà modifié dans la console (version > 1) n'est jamais écrasé.
UPDATE subscription_plan
   SET max_customers = 30,
       features = ARRAY['Toutes les fonctions', 'Sans carte bancaire'],
       version = version + 1,
       updated_at = greatest(updated_at, '2027-01-01T18:00:00Z')
 WHERE code = 'decouverte' AND version = 1;

UPDATE subscription_plan
   SET monthly_price_mad = 397,
       features = ARRAY['Clients illimités', 'Toutes les fonctions', 'Prix par point de vente'],
       status = 'PUBLISHED',
       version = version + 1,
       updated_at = greatest(updated_at, '2027-01-01T18:00:00Z')
 WHERE code = 'commerce' AND version = 1;

-- Six mois au prix de cinq, douze au prix de dix : 17 % en pourcentage entier.
UPDATE subscription_settings
   SET semiannual_discount_percent = 17,
       annual_discount_percent = 17,
       version = version + 1,
       updated_at = greatest(updated_at, '2027-01-01T18:00:00Z')
 WHERE version = 1;
