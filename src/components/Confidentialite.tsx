import { CONTACT, MISE_A_JOUR_CONFIDENTIALITE, RESPONSABLE } from '../config'
import { ArrowLeft, ShieldCheck } from 'lucide-react'

const Bloc = ({ titre, children }: { titre: string; children: React.ReactNode }) => (
  <section className="confid-bloc">
    <h2 className="confid-bloc-titre">{titre}</h2>
    <div className="confid-texte">{children}</div>
  </section>
)

const Contact = () => <a href={`mailto:${CONTACT}`}>{CONTACT}</a>

/** Politique de confidentialité et mentions légales, rédigées selon les recommandations de la CNIL. */
export default function Confidentialite({ integrated = false, onRetour }: { integrated?: boolean; onRetour?: () => void }) {
  return (
    <div className="confid">
      {!integrated && <header className="confid-header">
        <a className="confid-brand" href="/" aria-label="StackMonsters, accueil">
          <img src="/images/logo-badge.svg" alt="" />
          <span>STACK<em>MONSTERS</em></span>
        </a>
        <span className="confid-header-label"><ShieldCheck size={15} /> INFORMATIONS &amp; TRANSPARENCE</span>
      </header>}
      <div className="confid-main">
        <div className="confid-shell">
          <section className="confid-hero">
            <span className="confid-eyebrow"><ShieldCheck size={15} /> TES DONNÉES, TES DROITS</span>
            <h1>Confidentialité <em>&amp; mentions légales.</em></h1>
            <p>Comprendre quelles informations sont utilisées, pourquoi elles le sont et comment tu gardes le contrôle.</p>
            <span className="confid-updated">Dernière mise à jour : {MISE_A_JOUR_CONFIDENTIALITE}</span>
          </section>
          <div className="confid-sections">

            <Bloc titre="Qui est responsable ?">
              <p>
                Le responsable du traitement est {RESPONSABLE}, éditeur de StackMonsters à titre personnel. Pour toute
                question sur tes données ou pour exercer tes droits : <Contact />.
              </p>
            </Bloc>

            <Bloc titre="Quelles données, pourquoi, sur quelle base ?">
              <ul>
                <li>
                  <b>Compte</b> — adresse e-mail, code de connexion temporaire, jeton de session. But : te connecter
                  sans mot de passe. Base : exécution du service que tu demandes. L’e-mail est indispensable pour créer
                  un compte.
                </li>
                <li>
                  <b>Collection</b> — canettes, quantités, états, notes et photos. But : gérer ta collection,
                  visible de toi seul. Base : exécution du service. Les photos sont réduites et leurs métadonnées
                  (position, appareil) supprimées avant l’envoi.
                </li>
                <li>
                  <b>Sécurité</b> — empreintes chiffrées (HMAC) des adresses IP, jamais l’adresse en clair. But :
                  limiter les abus (connexions, signalements) et compter les connexions uniques. Base : intérêt légitime à protéger le
                  service.
                </li>
                <li>
                  <b>Mesure d’audience</b>, seulement si tu l’acceptes — type de visite, d’appareil, provenance et
                  identifiant aléatoire. But : savoir comment le service est utilisé. Base : ton consentement, que tu
                  peux retirer à tout moment dans Réglages.
                </li>
              </ul>
              <p>Aucune décision automatisée n’est prise à partir de tes données, et elles ne sont ni vendues ni louées.</p>
            </Bloc>

            <Bloc titre="Le Wiki partagé">
              <p>
                Chaque canette existe sous forme de fiche dans ce catalogue, visible des comptes connectés, sans
                aucun lien avec ton compte : ajouter une canette crée sa fiche si elle n’existe pas (nom, volume,
                catégorie, saveur, statut, pays). Une photo que tu envoies devient celle de la fiche si elle
                n’en a pas encore ; les photos envoyées auparavant restent privées. Tes notes, quantités et états n’y
                sont jamais envoyés.
              </p>
              <p>
                Chaque fiche garde sa provenance (ajout par code-barres, sans code-barres, reprise d’une collection) et
                ses dates, sans lien avec ton compte. Tu peux signaler une erreur sur une fiche : le motif saisi est
                transmis au responsable du Wiki, lui aussi sans lien avec ton compte, et conservé jusqu’à son
                traitement.
              </p>
              <p>
                Une fiche créée par un membre (ajout ou proposition) reste « En cours de vérification » jusqu’à la décision du
                responsable du Wiki, qui l’accepte ou la refuse. Ses décisions (date, motif) sont conservées avec la fiche ;
                l’auteur de la proposition n’est pas enregistré.
              </p>
              <p>
                Échanges : les canettes que tu possèdes en au moins 2 exemplaires comptent comme doubles, et tu peux
                noter celles que tu cherches. Les fiches n’en montrent que des nombres (« 2 collectionneurs l’ont en
                double »), jamais qui. L’interrupteur « Partage des doubles » des Réglages, activé par défaut, décide
                pour toute ta collection : coupé, aucun de tes doubles n’est compté. Ces données sont effacées avec ton
                compte ; une canette ajoutée à ta collection n’est plus « recherchée ».
              </p>
              <p>
                Mise en relation et messagerie : quand un collectionneur a en double une canette que tu cherches, tu
                en es prévenu sans savoir qui c’est. Si tu choisis « Échange », il est prévenu à son tour, sans
                savoir qui tu es. Si vous choisissez tous les deux « Échange », une messagerie s’ouvre entre vous :
                vos messages sont conservés et visibles de vous deux seulement, et ton adresse e-mail n’est jamais
                montrée. « Annuler » arrête la mise en relation sans prévenir l’autre. Ces échanges et messages sont
                masqués dès que l’un de vous deux demande la suppression de son compte (les échanges en cours sont
                annulés), puis effacés avec ce compte au moins 30 jours plus tard ; ils ne sont plus proposés si le partage des
                doubles est coupé.
              </p>
              <p>
                « Valider l’échange » : quand vous avez validé tous les deux, la canette est retirée de la collection
                de celui qui l’avait en double et ajoutée à celle de celui qui la cherchait. « Signaler » : la
                conversation est fermée pour vous deux et vous n’êtes plus mis en relation ; le motif choisi, tes
                précisions et la conversation sont alors lisibles par le responsable du service, sans ton adresse, pour
                traiter le signalement. Les signalements sont effacés avec la conversation.
              </p>
              <p>
                Messages du service et notifications : le responsable peut envoyer un message à tous les membres ; il
                s’affiche une fois à l’ouverture de l’appli. Si tu actives « Notifications » dans les Réglages, ton
                appareil reçoit aussi ces messages en notification système : l’adresse d’abonnement fournie par ton
                navigateur (service de notifications d’Apple, de Google ou de Mozilla) est alors conservée avec ton
                compte, jusqu’à ce que tu désactives les notifications ou supprimes ton compte. Aucune autre donnée
                n’est envoyée à ces services que le message lui-même, chiffré.
              </p>
              <p>
                Modération des comptes : le responsable peut bloquer un compte (plus aucune connexion possible) ou le
                supprimer, par exemple après des signalements ; la suppression par le responsable est immédiate et
                efface les mêmes données que celle que tu demandes toi-même. Si un compte bloqué est supprimé, une
                empreinte chiffrée (HMAC) de son adresse e-mail est conservée, jamais l’adresse elle-même, pour
                empêcher une nouvelle inscription avec cette adresse.
              </p>
            </Bloc>

            <Bloc titre="Combien de temps ?">
              <ul>
                <li>
                  Compte et collection : jusqu’à la suppression du compte. Quand tu la demandes, ils sont conservés
                  30 jours (compte désactivé, invisible des autres membres) pour que tu puisses annuler, puis effacés
                  définitivement, sauf signalement en cours d’examen : si tu as signalé un membre et que ce
                  signalement n’est pas encore traité, l’effacement attend la fin de son examen.
                </li>
                <li>Empreinte d’une adresse e-mail bloquée : jusqu’à la levée du blocage par le responsable.</li>
                <li>Sessions : 30 jours sans utilisation, 90 jours au plus après la connexion, ou jusqu’à la déconnexion.</li>
                <li>Codes de connexion : une heure environ ; compteurs de limitation (empreintes, jamais l’IP en clair) : 24 heures au plus.</li>
                <li>Empreintes d’IP des connexions uniques : 13 mois.</li>
                <li>Événements de mesure d’audience : 25 mois.</li>
                <li>Ton choix sur la mesure d’audience : 6 mois s’il s’agit d’un refus, 13 mois pour un accord ; la
                  question t’est ensuite reposée.</li>
              </ul>
            </Bloc>

            <Bloc titre="Ce qui est enregistré sur ton appareil">
              <p>StackMonsters n’utilise pas de cookie. Il conserve dans le stockage de ton navigateur :</p>
              <ul>
                <li>ton jeton de session — indispensable pour rester connecté ;</li>
                <li>une copie de ta collection et des photos déjà affichées — pour l’usage hors ligne ;</li>
                <li>ton choix sur la mesure d’audience et sa date ;</li>
                <li>un identifiant aléatoire de mesure — seulement après ton accord, effacé si tu le retires.</li>
              </ul>
              <p>« Se déconnecter » efface le jeton et la copie hors ligne de ta collection.</p>
            </Bloc>

            <Bloc titre="Qui traite les données ?">
              <ul>
                <li>Vercel Inc. — hébergement du site et de l’API, mesure d’audience.</li>
                <li>Neon Inc. — base de données.</li>
                <li>Resend — envoi des codes de connexion par e-mail, et réception des e-mails écrits à l’adresse de contact.</li>
              </ul>
              <p>
                La base de données et l’API sont hébergées aux États-Unis. Ces transferts hors de l’Union européenne
                s’appuient sur les garanties prévues par le RGPD : décision d’adéquation (Data Privacy Framework) pour
                les prestataires certifiés, ou clauses contractuelles types de la Commission européenne. Tu peux en
                obtenir le détail en écrivant à <Contact />.
              </p>
            </Bloc>

            <Bloc titre="Tes droits">
              <p>
                Tu peux accéder à tes données, les rectifier, les effacer, demander leur portabilité ou la limitation de
                leur traitement, t’opposer au traitement fondé sur l’intérêt légitime, retirer ton consentement et
                définir des directives sur le sort de tes données après ton décès.
              </p>
              <p>
                Dans Réglages, tu peux changer ton choix sur la mesure d’audience et supprimer ton compte (tu peux aussi
                écrire à <Contact />). La demande désactive aussitôt ton compte et ferme tes sessions sur tous tes
                appareils ; ton compte, ta collection (notes et photos comprises), tes échanges et tes messages sont
                conservés 30 jours, invisibles des autres membres, puis effacés définitivement (sauf signalement en
                cours d’examen : l’effacement attend la fin de l’examen d’un signalement que tu as fait). D’ici là, tu peux
                annuler en te reconnectant avec ton adresse. Les contributions au Wiki, qui n’ont jamais été liées à
                ton compte, restent anonymes. Exception : tant qu’un signalement te concernant est en cours d’examen, la
                suppression depuis les Réglages est refusée et se fait en écrivant à <Contact />, pour que le
                signalement et la conversation concernée puissent d’abord être examinés (la suppression les
                effacerait) ; ta demande est alors traitée après l’examen. Pour obtenir
                une copie de tes données (portabilité) ou exercer tes autres droits, écris à <Contact /> : une réponse
                est apportée dans un délai d’un mois.
              </p>
              <p>
                Si tu estimes que tes droits ne sont pas respectés, tu peux adresser une réclamation à la{' '}
                <a href="https://www.cnil.fr/fr/adresser-une-plainte" target="_blank" rel="noreferrer">CNIL</a>.
              </p>
            </Bloc>

            <Bloc titre="Mentions légales">
              <ul>
                <li>Éditeur et directeur de la publication : {RESPONSABLE}, particulier — <Contact />.</li>
                <li>Hébergeur : Vercel Inc., 440 N Barranca Ave #4133, Covina, CA 91723, États-Unis.</li>
              </ul>
              <p>
                StackMonsters est un projet indépendant, non affilié à Monster Energy. Les marques citées appartiennent à
                leurs propriétaires.
              </p>
            </Bloc>

          </div>
          <div className="confid-retour">
            <button className="confid-back" onClick={() => onRetour ? onRetour() : (window.location.hash = '')}>
              <ArrowLeft size={18} /> {integrated ? 'Retour au site vitrine' : 'Retour à l’application'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
