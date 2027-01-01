---
title: "Veille — la taille d'une source (spread, divergence) et la hauteur sur une couche horizontale"
lang: fr
publish: false
tags: [media, veille]
---

# Veille — la taille d'une source (spread, divergence) et la hauteur sur une couche horizontale

_Veille du 2026-12-21, faite par recherche web bornée (budget d'appels fixé). Sujet : étaler une source de un point à toutes les enceintes, et rendre une source en hauteur sur 5.1 / 7.1 sans saut. Ce qui n'a pas été lu dans le texte est marqué « non vérifié » ou « rapporté » : à relire avant d'en faire une règle de l'ADR._

J'ai fait 15 appels web, le plafond est atteint. La source principale est la norme **ITU-R BS.2127-1 (11/2023)**. J'ai lu son PDF officiel dans le texte, avec le code de référence EBU `ear`. Pulkki, Dolby et Pro Tools n'ont pu être lus que par des résumés de recherche : aes.org, aalto.fi et semanticscholar ont répondu 403, developer.dolby.com était injoignable et Springer demandait une connexion. Ce qui n'est pas lu en direct est marqué « non vérifié ».

### 1. MDAP et les autres méthodes publiées

- **MDAP (Pulkki, IEEE WASPAA 1999)** : on envoie le signal vers plusieurs directions VBAP voisines de la direction visée. Le but est une largeur constante quelle que soit la direction : en VBAP par paires ou triplets, la largeur change avec le nombre d'enceintes actives. En 2D, le cas le plus simple est une paire de sources virtuelles à ±θ. **Non vérifié** (titre et principe repris de citations, texte non lu). Nombre de directions en 3D et normalisation exacte : **non vérifiés**. VBIP : **non lu**.
- **BS.2127 §7.3.8.1, Spreading Panner** : 1652 directions virtuelles, une couronne tous les 5° d'élévation, avec `n = max(round(360/5·cosθ),1)` points par couronne. Les gains VBAP de chaque direction sont **précalculés au démarrage**. Pour une taille donnée, on calcule un poids par direction, on fait la somme pondérée des vecteurs de gains, puis on **normalise en puissance**.
- **§7.3.8.2.3, fonction de poids** : elle vaut 1 dans une forme « stade » `width × height` (en azimut/élévation), et un fondu la ramène de 1 à 0 sur 10°. Au-delà de 180° de largeur, la forme s'élargit : à 360° elle devient une **bande** qui a la même valeur à tous les azimuts d'une même élévation.
- **§7.3.8.2.2, petites tailles** : on fait un fondu `g = √(p·gs² + (1−p)·gp²)` entre les gains du point seul et ceux de l'étalement, avec `p = clip(max(w,h)/5°, 0, 1)`. Sans ce fondu, l'échantillonnage de la grille imposerait une taille minimale.
- **§7.3.8.2.1** : l'extent dépend aussi de la distance. Il vaut 360° à distance 0 et garde sa valeur d'origine à distance 1.
- **Divergence BS.2127 §7.3.7** : trois sources (centre, gauche, droite à ±`azimuthRange`). Les poids sont `gc = (1−x)/(x+1)` et `gl = gr = x/(x+1)` (leur somme vaut 1). Le code `gain_calc` combine ensuite les gains en puissance. La divergence fabrique une image fantôme à partir de deux sources latérales ; ce n'est pas une taille.
- **Pro Tools** (Reference Guide, via résumé de recherche) : à « Divergence » 100 %, le son est discret, une seule enceinte ; plus on baisse, plus il déborde sur les enceintes voisines. « Center % » règle le partage entre centre réel et centre fantôme L/R. Partiellement vérifié.
- **Dolby Atmos « size »** (page développeur Dolby, via résumé de recherche) : plus d'enceintes jouent l'objet, avec une **décorrélation automatique**. Avid conseille de ne pas dépasser environ 20. **Non vérifié en direct.**

### 2. Objet en hauteur sans enceintes hautes (BS.2127)

- **§6.1.3.1** : on ajoute toujours un haut-parleur **virtuel au nadir** (0,0,−1). On ajoute aussi un **virtuel au zénith** (0,0,1) s'il n'existe ni `T+000` ni `UH+180`. Chaque virtuel est au centre d'une `VirtualNgon` (§6.1.2.2), **repliée sur toutes les enceintes voisines avec le coefficient 1/√n**, puis normalisée en puissance.
- **§6.1.3.1.1** : si la couche haute est vide, chaque enceinte de la couche médiane est **dupliquée au même azimut** dans la couche haute et dans la couche basse. Le code les place à ±30°. Ces copies sont repliées directement (coefficient 1) sur leur enceinte d'origine.
- Conséquence en 5.1 / 7.1 (0+5+0, 0+7+0) : de 0° à environ 30° d'élévation, la source reste sur sa paire. Au-delà, elle s'étale progressivement vers **toutes les enceintes**, jusqu'à un gain égal au zénith. C'est **exactement le comportement voulu**, et il est normalisé.
- Je n'ai rien pu lire de fiable sur le comportement d'Atmos dans ce cas : **non vérifié**.

### 3. Décorrélation

- **Dans BS.2127, la décorrélation ne s'applique pas à l'extent.** §7.3.1 et §7.4 : seul le paramètre `diffuse` envoie le signal vers un bus décorrélé (`direct = g·√(1−diffuse)`, `diffuse = g·√diffuse`). L'extent passe par le chemin direct, sans décorrélation. Le texte informatif du §7.3.8.1 dit pourtant qu'extent et décorrélation ensemble donnent l'impression d'une source étendue.
- **Filtres §7.4** : un filtre FIR passe-tout à phase aléatoire de 512 échantillons **par enceinte**, avec une graine tirée du nom du canal. Le chemin direct est retardé de (N−1)/2 échantillons pour rester aligné.
- Ces filtres dépendent seulement du canal, pas de la source : **on peut donc les partager sur un bus commun** à toutes les sources (opération linéaire). C'est ma déduction, ce n'est pas écrit dans la norme.
- Risques d'un même mono à gain égal partout (filtrage en peigne qui change selon la place, image tirée vers l'enceinte la plus proche, image dans la tête) : connaissance générale, **non vérifiée dans cette veille**. On a seulement un témoignage Avid DUC sur une « phase weirdness » avec size.

### 4. Taille au casque (ambisonie)

- D'après des extraits du livre de Zotter & Frank _Ambisonics_ (Springer 2019), lus en résumé seulement : la largeur se prédit par `arccos‖rE‖`. La pondération **max-rE** donne la source la plus étroite. **Baisser l'ordre élargit** la source : l'ordre 1 avec max-rE ne descend pas sous environ ±45° en 2D. Il existe un article Zotter/Frank, « Efficient Phantom Source Widening and Diffuseness in Ambisonics » (titre vu, contenu **non lu**).
- Ma déduction, à valider : encoder une calotte de poids uniformes revient à appliquer **un gain par ordre** (0 à 3) sur les 16 canaux ACN. On peut aussi encoder la somme pondérée de plusieurs directions, comme en MDAP. À taille 1 il ne reste que l'ordre 0, le même signal dans les deux oreilles, donc une image dans la tête. Il faut limiter la taille au casque, ou ajouter de la décorrélation.

### Recommandation

1. **Méthode** : reprendre le Spreading Panner de BS.2127 §7.3.8, avec des gains précalculés au démarrage. Pour la hauteur, construire au-dessus de la couche 5.1/7.1 la topologie du §6.1.3 : copies virtuelles à ±30°, zénith et nadir virtuels, repliés en 1/√n. Pas besoin d'écrire un cas particulier pour le zénith : la norme le traite déjà.
2. **Loi de taille** : `size` ∈ [0,1] vers un rayon de calotte `r = size × 180°`, fondu de 10° au bord, plus le fondu `p` du §7.3.8.2.2 pour les petites tailles. Attention : à taille 1, une sphère uniforme ne donne **pas des gains égaux** en 5.1, parce que les surrounds couvrent des arcs plus larges. Si on veut vraiment « toutes les enceintes à égalité », il faut fondre vers `1/√N` près de 1. C'est un choix de conception, pas une règle de la norme.
3. **Lien hauteur → étalement** : il découle de la topologie du point 1 (pas d'étalement sous 30°, gains égaux à 90°). Pour un étalement plus précoce, ajouter une loi `size_eff = max(size, f(élévation))`. Ce serait notre propre réglage, à documenter comme tel.
4. **Sans saut** : les gains sont continus en position et en taille grâce aux fondus de 10° et 5°. On les recalcule au rythme des automations, et on les applique par rampes sur les `GainNode`. Attention au défaut `setTargetAtTime` déjà noté pour le moteur de test.
5. **Coût** : de l'ordre de 1652 × 8 multiplications-additions par mise à jour, une fois par changement et non par échantillon : négligeable. Décorrélation optionnelle sur le modèle du paramètre `diffuse` : 8 `ConvolverNode` de 512 échantillons partagés par toutes les sources, avec environ 5,3 ms de retard sur le chemin direct à 48 kHz.

### Sources

- ITU-R BS.2127-1, §6.1.2.2, §6.1.3.1, §6.1.3.1.1, §7.3.1, §7.3.7, §7.3.8.1, §7.3.8.2.1-3, §7.4 : https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.2127-1-202311-I!!PDF-E.pdf. - Code de référence EBU `ear` sur github.com/ebu/ebu_adm_renderer : `ear/core/objectbased/extent.py`, `gain_calc.py`, `decorrelate.py` et `ear/core/point_source.py`.
- Pulkki 1999, WASPAA, « Uniform spreading of amplitude panned virtual sources » : **non lu**, citations seulement.
- Zotter & Frank, _Ambisonics_, Springer 2019 ; DAGA 2022/2023 : extraits de recherche seulement.
- Pro Tools Reference Guide (ciufo.org/classes/482_sp16/media/pt_surround_11.pdf) et protoolstraining.com : résumé de recherche.
- Dolby « Atmos in studio » (developer.dolby.com) et Avid « Encoding and Delivering Dolby Atmos Music » : résumé de recherche, **non vérifiés**.
