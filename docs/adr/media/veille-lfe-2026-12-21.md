---
title: "Veille — l'envoi LFE par tranche"
lang: fr
publish: false
tags: [media, veille]
---

# Veille — l'envoi LFE par tranche

_Veille du 2026-12-21, faite par recherche web bornée (budget d'appels fixé). Sujet : envoyer une source mono ou stéréo vers le canal LFE en 5.1 / 7.1. Ce qui n'a pas été lu dans le texte est marqué « non vérifié » ou « rapporté » : à relire avant d'en faire une règle de l'ADR._

Niveau de preuve : j'ai relu le texte même de la spec Web Audio (Editor's Draft) et le source Chromium. Le reste (ITU, Dolby, éditeurs) ne vient que des extraits renvoyés par la recherche web : je l'indique « rapporté ». Le PDF de BS.775-4 est un scan, je n'ai pas pu le lire. Les pages Dolby « Encoding Guidelines » (404) et Apple Logic (corps de page absent) n'ont pas été lues non plus.

## 1. Normes du canal LFE

- **Bande passante et gain (BS.775-4)**, rapporté : LFE de 20 à 120 Hz, et +10 dB in-band à la lecture, mesuré avec un appareil de mesure sélectif en fréquence. Le rapport BS.2159-4 parle d'un passe-bas « brick-wall » à 120 Hz.
- **Mesure à l'oreille** : ces +10 dB ne veulent pas dire que le LFE sonne 10 dB plus fort au bruit rose. Un forum avance environ +4 dB : non normatif, non vérifié.
- **SMPTE et DTS** : non vérifiés, aucune source relue.
- **BS.1770 (sonie)**, rapporté pour les versions -0 à -5 : le LFE est exclu du calcul (« The LFE channel is not included »). EBU Tech 3341 le confirme pour le mode EBU : un appareil de mesure qui inclut le LFE doit l'afficher, car il n'est plus conforme.
- **Downmix stéréo** :
  - Dolby, rapporté (« A Guide to Dolby Metadata ») : « In all downmixes, the LFE channel is not included », en Lo/Ro comme en Lt/Rt.
  - BS.775, rapporté : le downmix 2/0 (Table 2, Annexe 4) laisse le LFE de côté. NRSC-R207 le décrit comme un downmix de fait 5.0 vers 2.0. Les coefficients exacts de la Table 2 ne sont pas vérifiés.
  - Web Audio §4.5, vérifié : `5.1 -> 2` vaut `L + √0.5·(C + SL)`, sans LFE.

## 2. Envoi LFE dans les consoles et DAW

- **Pro Tools**, rapporté (forums et guide tiers ; la doc Avid n'a pas été relue) :
  - le LFE fader du surround panner est post-fader et n'applique aucun filtre ;
  - on ne peut pas envoyer au LFE sans envoyer aussi aux enceintes principales ;
  - en pratique, beaucoup font un bus « LFE SEND » mono, avec un passe-bas vers 120 Hz au retour.
- **Nuendo / Cubase, VST MultiPanner**, rapporté (aide Steinberg) :
  - un réglage « LFE Level » ;
  - une entrée sans LFE (x.0) est « evenly distributed » vers le LFE ;
  - « No low-pass filtering is applied » ; une aide Nuendo plus récente cite un passe-bas optionnel, sans préciser à quel panner il s'applique ;
  - pas de LFE en Object Mode.
- **Logic**, rapporté (aide Apple) : un décalage de niveau LFE de +6 à −82 dB, ou muet. Aucun filtre : Apple conseille de mettre un Channel EQ sur le master surround, avec 120 Hz cité comme réglage standard dans une version de la doc.
- **Reaper**, rapporté et sources faibles : ReaSurround n'a pas de « puck » LFE, on y envoie par les curseurs d'entrée. Sinon, des sends manuels vers le canal 4 (« channel 6 » dans la numérotation à 1 du post cité).
- **Dolby Atmos**, rapporté (support Dolby et guides tiers) : un objet ne peut pas aller au LFE, seul le bed le peut. Un bed 9.1.6 se compose de 15 objets statiques et d'un canal LFE.
- **Constat commun** : aucun de ces outils ne filtre le send LFE par défaut ; c'est au mixeur de poser le passe-bas.

## 3. LFE ou bass management : qui fait quoi

- **Le LFE est du contenu**, décidé au mixage : un canal d'effet additionnel. Wikipedia « Bass management » : « LFE ≠ canal subwoofer ».
- **Le bass management relève de la restitution** : l'ampli renvoie au sub les graves des enceintes réglées « small » (passe-haut sur ces enceintes, passe-bas sur les graves redirigés), et y ajoute le LFE.
- **THX**, rapporté par un forum, non vérifié chez THX : coupure à 80 Hz, LR 4e ordre à 24 dB/oct. Le passe-bas du LFE reste à 120 Hz, ce n'est pas un crossover.
- **Dolby**, rapporté : pour la musique, il conseille de couper le LFE à 80 Hz si l'ampli a une coupure fixe à 80 Hz, sinon on perd ce qui est entre 80 et 120 Hz.
- **Conséquence pour la console** : elle fait le LFE. Le bass management est le travail de l'ampli, la console ne doit pas le refaire dans le mix.

## 4. Web Audio et Chromium

- **Ordre 5.1**, vérifié (§4.2) : `L R C LFE SL SR`, avec LFE à l'index 3.
- **Mises en page reconnues**, vérifié (§4.1) : seules mono, stéréo, quad et 5.1 sont obligatoires avec `channelInterpretation: "speakers"`. Le 7.1 n'est pas défini, donc en 7.1 il faut travailler en `"discrete"`.
- **Ordre 7.1 dans Chromium**, vérifié (`media/base/channel_layout.cc`, `CHANNEL_LAYOUT_7_1`) : `L R C LFE BL BR SL SR`, soit l'arrière aux index 4-5 et les côtés aux index 6-7. À l'inverse, `CHANNEL_LAYOUT_5_1` met SIDE_LEFT/SIDE_RIGHT aux index 4-5.
- **Ordre 7.1 côté Dolby** : il suit l'ordre SMPTE, mais je n'ai pas relu cet ordre 7.1 exact (non vérifié).
- **Up-mix et downmix en speakers**, vérifié (§4.4 et §4.5) : un up-mix met toujours `LFE = 0`, et le downmix vers stéréo jette le LFE.
- **Piège important**, vérifié (§1.13.5) : pour `lowpass` et `highpass`, le `Q` du BiquadFilterNode est en dB (α = sin ω0 / (2·10^(Q/20))). Le Butterworth Q = 0,7071 s'écrit donc **Q = −3,01**. Avec la valeur par défaut Q = 1, on aurait une bosse de résonance.
- **Pente du biquad**, vérifié : un `lowpass` seul descend à 12 dB/oct.
- **Linkwitz-Riley**, rapporté (Wikipedia, Douglas Self) : deux Butterworth du 2e ordre en cascade donnent un LR4 (24 dB/oct, −6 dB à la fréquence de coupure).

## Recommandation pour la console (mon avis, appuyé sur ce qui précède)

1. **Send LFE par tranche, coupé par défaut (−∞).** Aujourd'hui aucune source mono ou stéréo ne va au LFE, et le send le plus courant est un réglage à part.
2. **Valeur proposée quand on l'active : −10 dB.** L'ampli applique +10 dB in-band, donc le niveau dans le grave revient à 0 dB par rapport aux enceintes principales. La console ne doit jamais ajouter elle-même ces +10 dB.
3. **Position dans la tranche : post-fader et post-mute, indépendant du panoramique.** C'est le comportement documenté de Pro Tools ; pour Nuendo et Logic je ne l'ai pas vérifié. Un pré-fader pourra venir plus tard en option.
4. **Entrée stéréo : somme (L+R)×0,5 avant le send**, pour éviter +6 dB sur une source corrélée.
5. **Filtre : passe-bas à 120 Hz sur le bus LFE** (un seul filtre pour tout le bus, pas un par tranche : moins coûteux). Deux biquads `lowpass` en cascade avec `Q = −3.0103`, ce qui donne un LR4. Le bus garde la même fréquence de coupure pour tous ; une option à 80 Hz couvrirait le cas Dolby des amplis à coupure fixe.
6. **Ne pas filtrer les enceintes principales** : c'est du bass management, donc le rôle de l'ampli.
7. **En stéréo, le LFE est jeté** (BS.775, Dolby, Web Audio), avec un témoin visible « LFE non restitué ». C'est cohérent avec la règle des témoins.
8. **En binaural, à trancher par mesure.** Les sources se contredisent : un membre du staff Dolby, sur le forum Dolby, dit le LFE inclus (mono double à −3 dB, non vérifié officiellement) ; des blogs disent qu'il est exclu. Je propose une option par sortie binaurale, activée par défaut, qui remet le LFE en mono dans les deux oreilles. Sinon l'auditeur au casque perd le contenu du send.
9. **Mesure de sonie (BS.1770) : LFE exclu.**
10. **Sortie en ordre discrete**, avec `L R C LFE` aux index 0 à 3, et en 7.1 l'ordre Chromium `BL BR SL SR` à contrôler à la mire canal par canal.

## Sources

- ITU-R BS.775-4 (scan, non lu) : https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.775-4-202212-I!!PDF-E.pdf
- ITU-R BS.2159-4 : https://www.itu.int/dms_pub/itu-r/opb/rep/R-REP-BS.2159-4-2012-PDF-E.pdf
- ITU-R BS.1770-5 : https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1770-5-202311-I!!PDF-E.pdf
- EBU Tech 3341 : https://tech.ebu.ch/files/live/sites/tech/files/shared/tech/tech3341v4_0.pdf
- NRSC-R207 : https://www.nrscstandards.org/Reports/NRSC-R207.pdf
- Dolby Metadata Guide : https://professionalsupport.dolby.com/s/article/A-Guide-to-Dolby-Metadata
- Dolby, bed et ordre des canaux : https://professionalsupport.dolby.com/s/article/What-is-an-Object-Bed-and-how-do-I-set-it-up et https://professionalsupport.dolby.com/s/article/What-channel-order-should-be-used-for-assigning-bed-audio-to-the-Renderer
- Audient, objets et beds : https://audient.com/tutorial/objects-and-beds-explained/
- Forum Dolby, LFE au casque : https://developerkb.dolby.com/support/discussions/topics/16000020272
- Steinberg VST MultiPanner : https://archive.steinberg.help/nuendo/v11/en/cubase_nuendo/topics/surround_sound/surround_sound_plug_in_panel_r.html
- Apple Logic : https://support.apple.com/guide/logicpro/surround-panner-parameters-lgcp7a500829/mac
- Pro Tools (forums) : https://duc.avid.com/showthread.php?t=281329 et https://gearspace.com/board/post-production-forum/781698-lfe-channel-confusion.html
- Reaper : https://note.com/hmtnote/n/nbabe6be54fdb
- Bass management : https://en.wikipedia.org/wiki/Bass_management et https://www.avsforum.com/threads/understanding-lfe-crossover-frequency-and-bass-management.1357793/
- Web Audio API, §1.13.5, §4.1, §4.2, §4.4, §4.5 : https://webaudio.github.io/web-audio-api/
- Chromium : https://chromium.googlesource.com/chromium/src/+/HEAD/media/base/channel_layout.cc
- Linkwitz-Riley : https://en.wikipedia.org/wiki/Linkwitz%E2%80%93Riley_filter
