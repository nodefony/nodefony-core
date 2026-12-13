<% if (it.packageManager === "npm") { %># Quarantaine des versions tierces (npm ≥ 11.10) : une version publiée il y a
# moins de <%= it.quarantine.days %> jours n'est pas retenue quand npm RÉSOUT une plage. Un paquet
# piégé est presque toujours retiré dans ce délai. Sous verrou (`npm ci`), rien
# ne change : seule la résolution est filtrée.
#
# Les paquets du framework sont exemptés (exemption lue dès npm 11.17) : une
# application créée le jour d'une publication de Nodefony réclame cette version.
#
# Correctif urgent : npm install <paquet> --min-release-age=0
min-release-age=<%= it.quarantine.days %>
<% for (const pattern of it.quarantine.patterns) { %>min-release-age-exclude[]=<%= pattern %>
<% } %><% } %>
