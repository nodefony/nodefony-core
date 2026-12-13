<% if (it.packageManager === "bun") { %># Quarantaine des versions tierces : une version publiée il y a moins de
# <%= it.quarantine.days %> jours n'est pas retenue quand bun RÉSOUT une plage. Un paquet piégé est
# presque toujours retiré dans ce délai. Sous verrou figé, rien ne change.
#
# Les paquets du framework sont exemptés, un par un : bun n'accepte que des
# noms exacts dans cette liste, jamais un motif `@scope/*`.
#
# Correctif urgent : bun add <paquet> --minimum-release-age=0
[install]
minimumReleaseAge = <%= it.quarantine.seconds %>
minimumReleaseAgeExcludes = [
<% for (const name of it.quarantine.names) { %>  "<%= name %>",
<% } %>]
<% } %>
