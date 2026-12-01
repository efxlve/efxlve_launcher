/**
 * Changelog modal view.
 * Displays release history, newly added features, improvements, and bug fixes.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../../core/constants";
import { changelogRoot } from "../../core/dom";
import { icon } from "../../core/icons";
import { overlayThemeStyle } from "../../core/overlay-theme";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { currentLanguage, t } from "../../i18n";
import { embeddedContentShown, holdStoreOverlay, releaseStoreOverlay } from "../store/store-view";

export interface ChangelogText {
  en: string;
  tr: string;
}

export interface ChangelogRelease {
  version: string;
  date: string;
  items?: ChangelogText[];
  added?: ChangelogText[];
  improved?: ChangelogText[];
  fixed?: ChangelogText[];
}

export const CHANGELOG_DATA: ChangelogRelease[] = [
  {
    version: "0.1.83",
    date: "2026-12-01",
    added: [
      {
        en: "Xbox Store games you own show up in the library before you install them, with cover art and their store page, and the Xbox rescan finds a new purchase without a restart.",
        tr: "Sahip olduğunuz Xbox Store oyunları kurulmadan önce kapak görseli ve mağaza sayfasıyla kütüphanede görünüyor; Xbox yeniden taraması yeni satın alımı yeniden başlatmadan buluyor.",
      },
    ],
    improved: [
      {
        en: "The launcher wears the stack mark as its app and window icon, and the Christmas theme keeps its snowfall and top lights with a cleaner screen.",
        tr: "Başlatıcı uygulama ve pencere simgesi olarak yığın işaretini kullanıyor; Noel teması daha temiz bir ekranla kar yağışını ve üst ışıkları koruyor.",
      },
    ],
    fixed: [
      {
        en: "Battle.net games sold under a title the launcher did not know now import, and the rescan button refreshes the list.",
        tr: "Başlatıcının tanımadığı bir adla satılan Battle.net oyunları artık içe aktarılıyor ve yeniden tarama düğmesi listeyi yeniliyor.",
      },
      {
        en: "An empty library names the store you filtered, an empty installed view explains itself, and the store filter survives a restart.",
        tr: "Boş kütüphane filtrelediğiniz mağazanın adını söylüyor, boş kurulu görünümü kendini açıklıyor ve mağaza filtresi yeniden başlatmadan sonra korunuyor.",
      },
      {
        en: "A game owned in more than one linked client offers every copy in the version selector.",
        tr: "Birden fazla bağlı istemcide sahip olunan oyun sürüm seçicide her kopyayı sunuyor.",
      },
    ],
  },
  {
    version: "0.1.82",
    date: "2026-12-01",
    added: [
      {
        en: "Xbox achievements split into the base game and its add-on packs, and a Mythic badge marks the set once every original achievement is unlocked.",
        tr: "Xbox başarımları temel oyun ve ek paketleri olarak ayrılıyor; tüm özgün başarımlar açılınca Mythic rozeti seti işaretliyor.",
      },
      {
        en: "The launcher warns when the Windows Xbox service that awards achievements is stopped and opens Services for you.",
        tr: "Başarımları veren Windows Xbox hizmeti durdurulmuşsa başlatıcı uyarıyor ve Hizmetler'i sizin için açıyor.",
      },
    ],
    improved: [
      {
        en: "The in-game overlay groups base game and add-on achievements, each group with its own progress bar and count.",
        tr: "Oyun içi katman temel oyun ve ek paket başarımlarını grupluyor; her grubun kendi ilerleme çubuğu ve sayısı var.",
      },
    ],
    fixed: [
      {
        en: "Games whose achievements come from the EOS log show their real progress on the cover instead of the bare set size.",
        tr: "Başarımları EOS kaydından gelen oyunlar kapakta çıplak set sayısı yerine gerçek ilerlemeyi gösteriyor.",
      },
    ],
  },
  {
    version: "0.1.81",
    date: "2026-11-30",
    added: [
      {
        en: "Amazon games install from the launcher: they wait behind the active download, confirm before starting, resume after a restart, and back up saves when the game exits.",
        tr: "Amazon oyunları başlatıcıdan kuruluyor: etkin indirmenin arkasında bekliyor, başlamadan önce onay istiyor, yeniden başlatmadan sonra devam ediyor ve oyun kapanınca kayıtları yedekliyor.",
      },
      {
        en: "A searchable tips page and first-run cards walk new players through the card menu, download settings and Full Screen Mode.",
        tr: "Aranabilir ipuçları sayfası ve ilk açılış kartları yeni oyunculara kart menüsünü, indirme ayarlarını ve Tam Ekran Modunu gösteriyor.",
      },
      {
        en: "A Christmas theme brings animated snowfall, a decorated tree, reindeer with Santa, and a snowy scene with a snowman and animals.",
        tr: "Noel teması hareketli kar yağışı, süslenmiş bir ağaç, Noel Baba'lı ren geyikleri ve kardan adam ile hayvanların bulunduğu karlı bir sahne getiriyor.",
      },
    ],
    improved: [
      {
        en: "Pages, the profile, settings and screenshot previews return from a cache, so switching screens and scrolling stay smooth on low-end PCs, and the profile remembers its sort and activity range.",
        tr: "Sayfalar, profil, ayarlar ve ekran görüntüsü önizlemeleri önbellekten geri geliyor; düşük donanımlı bilgisayarlarda ekran değiştirmek ve kaydırmak akıcı kalıyor, profil sıralamayı ve etkinlik aralığını hatırlıyor.",
      },
    ],
    fixed: [
      {
        en: "The Minecraft Launcher no longer counts as a running game, a per-game automatic update switch is honored, and switching accounts leaves no other account's cached data behind.",
        tr: "Minecraft Başlatıcı artık açık oyun sayılmıyor, oyun başına otomatik güncelleme anahtarı dikkate alınıyor ve hesap değiştirirken başka hesabın önbellek verisi kalmıyor.",
      },
    ],
  },
  {
    version: "0.1.80",
    date: "2026-11-29",
    added: [
      {
        en: "GOG cloud saves work end to end: saves upload on exit, restore from a backup, and Galaxy picks up a moved or restored game.",
        tr: "GOG bulut kayıtları baştan sona çalışıyor: kayıtlar çıkışta yükleniyor, yedekten geri yükleniyor ve Galaxy taşınan ya da geri yüklenen oyunu görüyor.",
      },
      {
        en: "GOG games queue behind the active transfer, pick a language and install size first, resume after a restart, and list their add-ons and store screenshots.",
        tr: "GOG oyunları etkin aktarımın arkasında sıraya giriyor, önce dil ve kurulum boyutu seçiliyor, yeniden başlatmadan sonra devam ediyor; ek paketler ve mağaza ekran görüntüleri listeleniyor.",
      },
    ],
    fixed: [
      {
        en: "Renamed games keep their chosen name in the library, the game page and notifications, and a Store game installed on another drive is found instead of offered for install again.",
        tr: "Yeniden adlandırılan oyunlar kütüphanede, oyun sayfasında ve bildirimlerde seçilen adı koruyor; başka sürücüye kurulmuş Mağaza oyunu yeniden kurulum önerilmeden bulunuyor.",
      },
      {
        en: "GOG requests fail fast instead of hanging or returning cut-off data, its caches stay per account, and an interrupted install queue survives a restart.",
        tr: "GOG istekleri takılmak ya da eksik veri döndürmek yerine hemen hata veriyor, önbellekler hesap başına tutuluyor ve yarıda kalan kurulum sırası yeniden başlatmaya dayanıyor.",
      },
      {
        en: "Controller repeat moves one card per tap, profile rows no longer duplicate, and Steam achievements refresh with the latest answer.",
        tr: "Kontrolcü tekrarı her basışta tek kart ilerletiyor, profil satırları çoğalmıyor ve Steam başarımları en güncel yanıtla yenileniyor.",
      },
    ],
  },
  {
    version: "0.1.79",
    date: "2026-11-27",
    fixed: [
      {
        en: "Switching Epic accounts keeps each account's playtime, achievements and skipped games separate, asks to sign in again cleanly if a session expires, and shows a loading status instead of an empty library during the first read.",
        tr: "Epic hesapları arasında geçiş yaparken oynama süreleri, başarımlar ve atlanan oyunlar hesaplara göre ayrılıyor; oturum süresi dolduğunda yeniden giriş isteniyor ve ilk okumada boş kütüphane yerine okuma durumu gösteriliyor.",
      },
      {
        en: "Moving, repairing, cancelling or changing optional packs for Epic games preserves existing files, keeps download and setup progress in step, and places Cancel next to the download button on the game page.",
        tr: "Epic oyunlarını taşıma, onarma, iptal etme veya isteğe bağlı paketleri değiştirme işlemleri mevcut dosyaları koruyor, indirme ve kurulum ilerlemesini eşzamanlı gösteriyor ve İptal düğmesini oyun sayfasında indirme düğmesinin yanına yerleştiriyor.",
      },
      {
        en: "Uninstalled Steam games load achievements reliably with a signed-in session or API key, and Epic profile completions and XP count accurately across all owned games.",
        tr: "Kurulu olmayan Steam oyunlarının başarımları artık açık oturum veya API anahtarıyla güvenilir biçimde yükleniyor; Epic profilindeki tamamlanan oyunlar ve XP puanları tüm oyunlarda doğru sayılıyor.",
      },
      {
        en: "Restoring a save backup cleanly replaces old save files with safety path checks, and save backups and Epic playtime history show real calendar dates.",
        tr: "Kayıt yedeği geri yüklenirken eski kayıt dosyaları yol güvenliği kontrolüyle temiz biçimde değiştiriliyor; yedekler ve Epic oynama geçmişi artık gerçek takvim tarihlerini gösteriyor.",
      },
      {
        en: "Controller navigation avoids unintended double presses and top-row library filter focus drift, and missing or inaccurate translations across all 16 languages have been fixed.",
        tr: "Kontrolcüyle gezinirken oluşan çift basma ve kütüphane üst satır filtre odak kayması sorunları giderildi; 16 dilin tamamındaki eksik ve hatalı çeviriler düzeltildi.",
      },
    ],
  },
  {
    version: "0.1.78",
    date: "2026-11-27",
    fixed: [
      {
        en: "The Store launcher button only appears when the official client is actually installed.",
        tr: "Mağaza launcher düğmesi yalnızca resmî istemci gerçekten kuruluysa görünüyor.",
      },
      {
        en: "Changing an Epic game's selected packs now downloads them instead of marking them installed while their files are missing; Repair also completes an interrupted install.",
        tr: "Bir Epic oyununun seçili paketlerini değiştirmek artık onları indiriyor; dosyaları eksikken kurulu olarak işaretlenmiyor. Onarım da yarıda kalan kurulumu tamamlıyor.",
      },
    ],
  },
  {
    version: "0.1.77",
    date: "2026-11-27",
    added: [
      {
        en: "An Open launcher button in the Stores header starts the official client for the active store. It can be hidden in Settings > Appearance.",
        tr: "Mağazalar başlığındaki Open launcher düğmesi açık mağazanın resmî istemcisini başlatıyor. Ayarlar > Görünüm'den gizlenebiliyor.",
      },
      {
        en: "Epic sign-in now opens inside the launcher and connects the account automatically.",
        tr: "Epic girişi artık launcher içinde açılıyor ve hesabı otomatik bağlıyor.",
      },
    ],
    fixed: [
      {
        en: "Detected Epic Games Launcher games can be imported again; connecting Epic also downloads the helper automatically.",
        tr: "Algılanan Epic Games Launcher oyunları yeniden içe aktarılabiliyor; Epic bağlanırken yardımcı araç da otomatik indiriliyor.",
      },
      {
        en: "Custom games now appear in Recently played on the sidebar.",
        tr: "Custom oyunlar artık kenar çubuğundaki Son oynananlar listesinde görünüyor.",
      },
      {
        en: "A queued download row no longer shows the installed game's size as the download size.",
        tr: "Sıradaki indirme satırı artık kurulu oyunun boyutunu indirme boyutu gibi göstermiyor.",
      },
    ],
  },
  {
    version: "0.1.76",
    date: "2026-11-27",
    improved: [
      {
        en: "Long detected-game lists in Settings stay behind one disclosure and scroll in place, so the page stays short.",
        tr: "Ayarlar'daki uzun algılanan oyun listeleri tek bir açılır bölümde kalıyor ve kendi içinde kaydırılıyor; sayfa kısa kalıyor.",
      },
    ],
    fixed: [
      {
        en: "An Epic update that finishes no longer keeps offering the same update; a stale Epic Games Launcher record can no longer overwrite the build Efxlve installed.",
        tr: "Bitmiş bir Epic güncellemesi artık aynı güncellemeyi tekrar sunmuyor; eski bir Epic Games Launcher kaydı, Efxlve'nin kurduğu sürümün üzerine yazamıyor.",
      },
      {
        en: "The Epic Games Launcher sync now shows the sign-in step when the Epic account is not connected, instead of finishing with nothing.",
        tr: "Epic hesabı bağlı değilken Epic Games Launcher eşitlemesi artık hiçbir şey yapmadan bitti demek yerine giriş adımını gösteriyor.",
      },
    ],
  },
  {
    version: "0.1.75",
    date: "2026-11-26",
    added: [
      {
        en: "The After playing section now covers Epic Games Launcher, GOG Galaxy and Amazon Games, so each client can close when its game ends.",
        tr: "Oyun Sonrası bölümü artık Epic Games Launcher, GOG Galaxy ve Amazon Games'i de kapsıyor; her istemci oyunu bitince kapanabiliyor.",
      },
      {
        en: "Amazon Games joins the optional official-client handoff: new downloads open the Amazon Games App, and App-installed games launch through it.",
        tr: "Amazon Games de isteğe bağlı resmî istemci devrine katıldı: yeni indirmeler Amazon Games App'te açılıyor, App'in kurduğu oyunlar onun üzerinden başlatılıyor.",
      },
    ],
    improved: [
      {
        en: "The direct EA and Ubisoft install switches now start off and are labelled experimental, so nothing skips the official client until you turn them on.",
        tr: "EA ve Ubisoft için doğrudan kurulum anahtarları artık kapalı başlıyor ve deneysel olarak işaretli; sen açana kadar hiçbir şey resmî istemciyi atlamıyor.",
      },
    ],
    fixed: [
      {
        en: "Settings > Launchers rescans when you open it and has a Rescan button, and the Epic Games Launcher is found in its new per-user install folder.",
        tr: "Ayarlar > Başlatıcılar sayfası açıldığında yeniden tarıyor ve bir Yeniden Tara düğmesi var; Epic Games Launcher yeni kullanıcıya özel kurulum klasöründe bulunuyor.",
      },
      {
        en: "With the handoff switch on, starting a new Epic or GOG download opens the official client instead of downloading inside Efxlve.",
        tr: "Devretme anahtarı açıkken yeni bir Epic veya GOG indirmesi başlatmak, Efxlve içinde indirmek yerine resmî istemciyi açıyor.",
      },
    ],
  },
  {
    version: "0.1.74",
    date: "2026-11-26",
    added: [
      {
        en: "Installed Epic games now show their optional packs in Manage, so game modes and high-resolution textures can be added without reinstalling the game.",
        tr: "Kurulu Epic oyunları isteğe bağlı paketlerini artık Yönet ekranında gösteriyor; oyun modları ve yüksek çözünürlüklü dokular oyun yeniden kurulmadan eklenebiliyor.",
      },
      {
        en: "An optional \"Use official client\" switch for Epic Games and GOG: games installed by the Epic Games Launcher or GOG Galaxy can start, update and uninstall through that client.",
        tr: "Epic Games ve GOG için isteğe bağlı \"Resmî istemciyi kullan\" anahtarı: Epic Games Launcher veya GOG Galaxy'nin kurduğu oyunlar o istemci üzerinden başlatılabilir, güncellenebilir ve kaldırılabilir.",
      },
    ],
    fixed: [
      {
        en: "A resumed Epic download shows the size of the whole installed folder instead of only the files fetched in the last session.",
        tr: "Devam ettirilen bir Epic indirmesi, yalnızca son oturumda indirilen dosyaların değil tüm kurulu klasörün boyutunu gösteriyor.",
      },
      {
        en: "An Epic install record with a non-ASCII title no longer makes legendary report every game as not installed.",
        tr: "ASCII dışı bir başlık içeren Epic kurulum kaydı, legendary'nin tüm oyunları kurulu değil olarak görmesine neden olmuyor.",
      },
      {
        en: "Games installed by the rebuilt Epic Games Launcher are detected and imported again; its install records moved out of the old ProgramData folder.",
        tr: "Yenilenen Epic Games Launcher'ın kurduğu oyunlar yeniden algılanıyor ve içe aktarılıyor; kurulum kayıtları eski ProgramData klasöründen taşınmıştı.",
      },
    ],
  },
  {
    version: "0.1.73",
    date: "2026-11-25",
    added: [
      {
        en: "Paste a list of achievement names into the achievement editor to mark them as earned in one go.",
        tr: "Başarım düzenleyicisine bir başarım adları listesi yapıştırarak hepsini tek seferde kazanılmış olarak işaretleyin.",
      },
    ],
    fixed: [
      {
        en: "EOS achievements stay on the game after it is uninstalled instead of disappearing with the install.",
        tr: "EOS başarımları oyun kaldırıldıktan sonra kurulumla birlikte kaybolmak yerine oyunda kalıyor.",
      },
      {
        en: "The EA App no longer reports the port 3216 error when a game started from the launcher opens it for online play.",
        tr: "Launcher'dan başlatılan bir oyun online oynamak için EA App'i açtığında EA App artık 3216 portu hatası vermiyor.",
      },
    ],
  },
  {
    version: "0.1.72",
    date: "2026-11-25",
    fixed: [
      {
        en: "Online services in EA games started without the EA App now sign in correctly instead of reporting online functions as unavailable.",
        tr: "EA App olmadan başlatılan EA oyunlarında çevrimiçi servisler artık \"çevrimiçi işlevler kullanılamıyor\" demek yerine doğru şekilde oturum açıyor.",
      },
      {
        en: "The presence and voice-status requests EA games send to the client are answered, so they no longer wait on a missing reply.",
        tr: "EA oyunlarının istemciye gönderdiği durum ve ses durumu istekleri artık cevaplanıyor; eksik yanıtı beklemiyorlar.",
      },
    ],
  },
  {
    version: "0.1.71",
    date: "2026-11-25",
    fixed: [
      {
        en: "A game's install size now shows the whole folder after an Epic download was resumed, instead of only the part that downloaded last.",
        tr: "Bir oyunun kurulum boyutu, Epic indirmesi devam ettirildikten sonra artık yalnızca son indirilen kısmı değil tüm klasörü gösteriyor.",
      },
      {
        en: "EA games started from the launcher report your own account identity, so existing saves load, and the EA App no longer shows the port 3216 error after the game closes.",
        tr: "Launcher'dan başlatılan EA oyunları kendi hesap kimliğini görüyor; mevcut kayıtlar açılıyor ve oyun kapandıktan sonra EA App artık 3216 portu hatası göstermiyor.",
      },
    ],
  },
  {
    version: "0.1.70",
    date: "2026-11-25",
    fixed: [
      {
        en: "Starting or resuming an Epic download shows the transfer immediately, so the game no longer disappears while the launcher prepares it.",
        tr: "Bir Epic indirmesi başlatıldığında veya devam ettirildiğinde indirme hemen görünüyor; hazırlanırken oyun artık kaybolmuyor.",
      },
      {
        en: "Pressing Resume on a download that is already running shows its live progress instead of an \"another download is active\" error.",
        tr: "Zaten çalışan bir indirmede Devam Et'e basmak artık \"başka bir aktif indirme var\" hatası yerine gerçek ilerlemeyi gösteriyor.",
      },
      {
        en: "EA games started without the EA App now report your own account identity, so existing saves load instead of being reported as corrupt.",
        tr: "EA App olmadan başlatılan EA oyunları artık kendi hesap kimliğini görüyor; mevcut kayıtlar bozuk denmek yerine açılıyor.",
      },
      {
        en: "The EA App no longer shows the port 3216 connection error after a game started from the launcher has closed.",
        tr: "Launcher'dan başlatılan bir oyun kapandıktan sonra EA App artık 3216 portu bağlantı hatası göstermiyor.",
      },
    ],
  },
  {
    version: "0.1.69",
    date: "2026-11-25",
    improved: [
      {
        en: "Removing a large Ubisoft game no longer freezes the launcher while the folder is deleted.",
        tr: "Büyük bir Ubisoft oyunu kaldırılırken klasör silinene kadar launcher artık donmuyor.",
      },
    ],
    fixed: [
      {
        en: "An interrupted Epic download survives a launcher restart: the Downloads page shows how far it got, its downloaded size and a Resume button, and the game card offers Resume too.",
        tr: "Yarıda kalan Epic indirmeleri launcher yeniden açıldığında kaybolmuyor: İndirmeler sayfası ne kadarının indiğini, boyutunu ve Devam Et düğmesini gösteriyor; oyun kartında da Devam Et çıkıyor.",
      },
      {
        en: "Uninstalling an Amazon, Ubisoft or GOG game now deletes the game folder itself instead of trusting the store record. If a file keeps the folder locked, the launcher names the folder and keeps the game listed so you can retry.",
        tr: "Amazon, Ubisoft veya GOG oyunlarını kaldırmak artık mağaza kaydına güvenmek yerine oyun klasörünü doğrudan siliyor. Bir dosya klasörü kilitli tutuyorsa launcher klasörün yolunu gösteriyor ve tekrar deneyebilmen için oyunu listede bırakıyor.",
      },
    ],
  },
  {
    version: "0.1.68",
    date: "2026-11-25",
    added: [
      {
        en: "Library games can be renamed from the right-click menu or the game page. The new name follows the game across the launcher, while store files, saves and achievements keep the real title.",
        tr: "Kitaplıktaki oyunlar sağ tık menüsünden veya oyun sayfasından yeniden adlandırılabiliyor. Yeni ad oyunu launcher genelinde takip ediyor; mağaza dosyaları, kayıtlar ve başarımlar gerçek adı kullanmaya devam ediyor.",
      },
    ],
    fixed: [
      {
        en: "Closing an EA game now frees its LSX port, so the EA App can start again without the EC:10701 error.",
        tr: "Bir EA oyunu kapatıldığında LSX portu artık serbest bırakılıyor; EA App, EC:10701 hatası olmadan yeniden başlayabiliyor.",
      },
    ],
  },
  {
    version: "0.1.67",
    date: "2026-11-25",
    added: [
      {
        en: "Recent achievements on the profile open a hover card with the achievement art, its description and the unlock date.",
        tr: "Profildeki son başarımlar; başarım görselini, açıklamasını ve açıldığı tarihi gösteren bir kartla açılıyor.",
      },
    ],
    improved: [
      {
        en: "Install options for size, language and game modes now sit together in one compact panel inside the install dialog.",
        tr: "Boyut, dil ve oyun modu seçenekleri artık kurulum penceresindeki tek ve derli toplu bir panelde yer alıyor.",
      },
    ],
    fixed: [
      {
        en: "Fortnite shows its real download size and lets you choose game modes before installing, and Neon Grid keeps the game page scrollbar visible with the install path field in a single frame.",
        tr: "Fortnite gerçek indirme boyutunu gösteriyor ve kurulumdan önce oyun modu seçilebiliyor; Neon Grid'de oyun sayfasının kaydırma çubuğu görünür kalıyor ve kurulum yolu alanı tek çerçevede duruyor.",
      },
      {
        en: "Profile game cards no longer show the browser's own tooltip on top of the custom hover card.",
        tr: "Profil oyun kartları artık özel kartın üzerinde tarayıcının kendi ipucunu göstermiyor.",
      },
    ],
  },
  {
    version: "0.1.66",
    date: "2026-11-24",
    improved: [
      {
        en: "The in-game overlay has a new look: rounded glass cards, cleaner chrome and smoother scrolling, with less GPU work behind it.",
        tr: "Oyun içi katman yeni bir görünüme kavuştu: yuvarlatılmış cam kartlar, daha temiz bir çerçeve ve daha akıcı kaydırma; arkasında daha az GPU yükü var.",
      },
      {
        en: "Achievement notifications show the game cover and unlock icon, the animation and position pickers explain their choices, and library cards keep per-game achievement counts across restarts.",
        tr: "Başarım bildirimleri oyunun kapağını ve açılan başarımın simgesini gösteriyor; animasyon ve konum seçicileri ne yaptıklarını açıklıyor ve kitaplık kartları oyun başına başarım sayılarını yeniden başlatmadan sonra da koruyor.",
      },
    ],
    fixed: [
      {
        en: "Epic updates no longer fail with an installed-data lock after an earlier session left a download running; the launcher now ends its download processes with it, and a stopped download resumes from its saved point.",
        tr: "Önceki bir oturum indirme bıraktığı için Epic güncellemeleri artık \"installed data lock\" hatasıyla düşmüyor; başlatıcı indirme süreçlerini kendisiyle birlikte kapatıyor ve duran indirme kaydedilen noktadan devam ediyor.",
      },
      {
        en: "Epic save uploads finish before the launcher closes, uninstalls stay inside the configured game folder, and the library stays responsive while a game is running.",
        tr: "Epic kayıt yüklemeleri başlatıcı kapanmadan tamamlanıyor, kaldırmalar yapılandırılmış oyun klasörünün içinde kalıyor ve bir oyun çalışırken kitaplık akıcı kalıyor.",
      },
      {
        en: "Overlay browser and music controls that stayed in English now follow the selected language.",
        tr: "İngilizce kalan katman tarayıcısı ve müzik kontrolleri artık seçilen dili izliyor.",
      },
    ],
  },
  {
    version: "0.1.65",
    date: "2026-11-23",
    added: [
      {
        en: "A new Exophase tab mirrors your public Exophase profile: games, trophies, playtime, world rank and recent unlocks. Hide it from Settings → Integrations → Exophase.",
        tr: "Yeni Exophase sekmesi herkese açık profilinizi gösteriyor: oyunlar, kupalar, oynama süresi, dünya sıralaması ve son açılanlar. Ayarlar → Entegrasyonlar → Exophase bölümünden gizlenebilir.",
      },
      {
        en: "Profile screenshots capture the whole profile page into a folder you choose.",
        tr: "Profil ekran görüntüleri tüm profil sayfasını seçtiğiniz klasöre kaydediyor.",
      },
    ],
    improved: [
      {
        en: "The Profile page has a new layout with a larger banner, play activity, completion stats, recently played games and a cleaner achievement catalog.",
        tr: "Profil sayfası daha büyük bir afiş, oyun etkinliği, tamamlama istatistikleri, son oynanan oyunlar ve daha temiz bir başarım kataloğuyla yeni bir düzene kavuştu.",
      },
      {
        en: "Exophase covers use your library's portrait art first, then IGDB, and landscape store art is contained instead of cropped.",
        tr: "Exophase kapakları önce kütüphanenizdeki dikey görseli, sonra IGDB'yi kullanıyor; yatay mağaza görselleri kırpılmak yerine tam gösteriliyor.",
      },
    ],
    fixed: [
      {
        en: "The Profile and Exophase pages no longer flash or jump while covers and background data load, and a changed Exophase username no longer keeps the previous profile.",
        tr: "Profil ve Exophase sayfaları kapaklar ve arka plan verileri yüklenirken artık yanıp zıplamıyor; değiştirilen Exophase kullanıcı adı eski profili göstermiyor.",
      },
    ],
  },
  {
    version: "0.1.64",
    date: "2026-11-21",
    improved: [
      {
        en: "The theme gallery loads in batches as you scroll, so browsing 250 themes stays smooth on older PCs.",
        tr: "Tema galerisi kaydırdıkça parça parça yükleniyor; 250 temada gezinmek eski bilgisayarlarda da akıcı kalıyor.",
      },
    ],
    fixed: [
      {
        en: "The launcher no longer freezes when the Spotify sidebar checks its session.",
        tr: "Spotify kenar çubuğu oturumu kontrol ederken launcher artık donmuyor.",
      },
      {
        en: "The Neon Grid (Cyberpunk) theme keeps its look without repainting the whole page on every scroll.",
        tr: "Neon Izgara (Cyberpunk) teması görünümünü koruyor ve her kaydırmada tüm sayfayı yeniden çizmiyor.",
      },
    ],
  },
  {
    version: "0.1.63",
    date: "2026-11-21",
    improved: [
      {
        en: "After a hard close from Task Manager, an installer or an anti-cheat, the next start records when the previous session was last alive and how long it ran, so a silent exit can be dated.",
        tr: "Görev Yöneticisi, bir kurulum veya bir anti-cheat tarafından zorla kapatıldığında, sonraki açılış önceki oturumun en son ne zaman çalıştığını ve ne kadar sürdüğünü kaydediyor; sessiz bir kapanışın zamanı böylece bilinebiliyor.",
      },
    ],
    fixed: [
      {
        en: "The in-game achievement notification keeps its card layout, artwork and tier colour.",
        tr: "Oyun içi başarım bildirimi kart düzenini, görselini ve seviye rengini koruyor.",
      },
      {
        en: "Discord Rich Presence keeps running when the launcher was started without a console window.",
        tr: "Launcher konsol penceresi olmadan başlatıldığında Discord Rich Presence çalışmaya devam ediyor.",
      },
      {
        en: "The Spotify sidebar's session check no longer writes an error into the crash log every ten seconds.",
        tr: "Spotify kenar çubuğunun oturum kontrolü artık her on saniyede çökme günlüğüne hata yazmıyor.",
      },
    ],
  },
  {
    version: "0.1.62",
    date: "2026-11-20",
    added: [
      {
        en: "The command palette remembers the last five games you opened, searches by acronym or number (`gta`, `rdr2`, `gta 5`), includes custom games, and offers Install for Epic, GOG, Amazon and companion stores.",
        tr: "Komut paleti son açtığın beş oyunu hatırlıyor; `gta`, `rdr2` veya `gta 5` gibi kısaltma ve sayılarla arıyor, özel oyunları dahil ediyor ve Epic, GOG, Amazon ile companion mağazalarında Yükle sunuyor.",
      },
      {
        en: "The theme gallery gains favorites and a favorites filter; cloned themes keep the source backdrop, gallery gradient, glass panels and structural style.",
        tr: "Tema galerisine favoriler ve favori filtresi geldi; klonlanan temalar kaynak arka planı, galeri gradyanını, cam panelleri ve yapısal görünümü koruyor.",
      },
      {
        en: "The built-in catalog grows to 250 themes, with 28 physical case styles and `.efxpack` packs that carry several themes and their shared wallpapers.",
        tr: "Yerleşik tema kataloğu 250 temaya çıktı; 28 fiziksel kutu stili ve birkaç temayı ortak duvar kağıtlarıyla taşıyan `.efxpack` paketleri eklendi.",
      },
    ],
    improved: [
      {
        en: "Theme wallpapers now live in IndexedDB and survive metadata-only saves; theme search and switching no longer rebuild the whole page.",
        tr: "Tema duvar kağıtları artık IndexedDB'de tutuluyor ve yalnızca üst veri kaydedildiğinde kaybolmuyor; tema arama ve değiştirme tüm sayfayı yeniden kurmuyor.",
      },
      {
        en: "Locked achievement art stays grey until it is earned, the earned picture swaps in, and profile pins refresh after an unlock.",
        tr: "Kilitli başarım görseli kazanılana kadar gri kalıyor, kazanılınca görsel değişiyor ve başarım açıldıktan sonra profildeki sabitlenmiş kartlar yenileniyor.",
      },
    ],
    fixed: [
      {
        en: "Search no longer freezes on the first character when a library title contains a prototype name such as Bridge Constructor; GTA VI and other custom games now appear by full or short name.",
        tr: "Kütüphanede Bridge Constructor gibi prototip adı taşıyan bir oyun varken arama ilk harfte donmuyor; GTA VI ve diğer özel oyunlar tam veya kısa adlarıyla görünüyor.",
      },
      {
        en: "The command palette input no longer draws a second neon border in Neon Grid, and a cloned theme no longer loses its source look, wallpapers or preview gradient.",
        tr: "Komut paletinin giriş alanı Neon Grid'de ikinci bir neon çerçeve çizmiyor; klonlanan tema kaynak görünümünü, duvar kağıtlarını veya önizleme gradyanını kaybetmiyor.",
      },
    ],
  },
  {
    version: "0.1.61",
    date: "2026-11-19",
    added: [
      {
        en: "A game page's More menu can fix its metadata: search IGDB and HowLongToBeat, pick the right entry, or return to automatic matching. The page, the library sort and later launches all use the choice.",
        tr: "Oyun sayfasının Diğer menüsü artık üst veriyi düzeltebiliyor: IGDB ve HowLongToBeat'te arayın, doğru kaydı seçin ya da otomatik eşleştirmeye dönün. Sayfa, kütüphane sıralaması ve sonraki açılışlar bu seçimi kullanır.",
      },
      {
        en: "Epic games whose achievements live only in Epic Online Services now show their unlocks: the launcher reads them from the game's own log, keeps what earlier sessions wrote, and the achievements tab explains where the list comes from.",
        tr: "Başarımları yalnızca Epic Online Services'te tutulan Epic oyunları artık açtıklarını gösteriyor: launcher bunları oyunun kendi günlüğünden okuyor, önceki oturumların yazdıklarını saklıyor ve başarımlar sekmesi listenin nereden geldiğini açıklıyor.",
      },
    ],
    improved: [
      {
        en: "Achievement cards can be tuned further: a custom accent colour, card opacity, a screen-edge margin, a completion progress bar, a spoiler-safe description, and a separate chime for ultra-rare and platinum unlocks.",
        tr: "Başarım kartları daha da ayarlanabiliyor: özel vurgu rengi, kart saydamlığı, ekran kenarı boşluğu, tamamlama ilerleme çubuğu, spoiler korumalı açıklama ve ultra nadir ile platin başarımlar için ayrı bir ses.",
      },
      {
        en: "One animation choice now drives the whole card (minimal, slide, soft or pop), and the live preview in Settings plays the real card with its picture.",
        tr: "Tek bir animasyon seçimi artık tüm kartı yönetiyor (sade, kaydırma, yumuşak veya belirme) ve Ayarlar'daki canlı önizleme gerçek kartı görseliyle oynatıyor.",
      },
    ],
    fixed: [
      {
        en: "IGDB finds a game by its Steam, GOG or Amazon id again, and a stored match that points at a same-named game from another year is looked up again. Portal is no longer the 1986 game.",
        tr: "IGDB bir oyunu artık Steam, GOG veya Amazon kimliğinden buluyor; başka yıla ait aynı adlı bir oyunu gösteren kayıt yeniden aranıyor. Portal artık 1986'daki oyun değil.",
      },
      {
        en: "HowLongToBeat keeps the base game ahead of its DLC chapters and refreshes the lengths stored by earlier versions, so a chapter's time no longer stands in for the whole game.",
        tr: "HowLongToBeat, ana oyunu DLC bölümlerinin önünde tutuyor ve eski sürümlerin sakladığı süreleri yeniliyor; artık bir bölümün süresi oyunun tamamı yerine geçmiyor.",
      },
      {
        en: "Achievement settings, archive and overlay text that stayed in English now follow the selected language.",
        tr: "İngilizce kalan başarım ayarları, arşiv ve arayüz üstü metinleri artık seçilen dili izliyor.",
      },
    ],
  },
  {
    version: "0.1.60",
    date: "2026-11-18",
    added: [
      {
        en: "Game Archive: back up an installed Steam, Epic, GOG, Amazon or custom game to USB or disc-sized parts, with a size estimate, optional xtool precompression and checksums on every block; restore it later without downloading the game again. Each part carries Reed-Solomon parity, so a damaged shard can be repaired during restore. An optional full-volume mode doubles the archive size so a whole lost disc can be rebuilt.",
        tr: "Oyun Arşivi: kurulu bir Steam, Epic, GOG, Amazon veya özel oyunu USB'ye ya da disk boyutunda parçalara yedekleyin; boyut tahmini, isteğe bağlı xtool ön sıkıştırması ve her blokta sağlama toplamı var. Oyunu daha sonra yeniden indirmeden geri yükleyin. Her parça Reed-Solomon parity taşıyor; hasarlı bir shard geri yükleme sırasında onarılabiliyor. İsteğe bağlı tam hacim modu arşivi iki katına çıkararak kaybolan bir diskin tamamının yeniden oluşturulmasını sağlıyor.",
      },
      {
        en: "Windows can burn each part with the built-in IMAPI2 engine, show the inserted media and free space, and quick- or full-erase a rewritable disc before reuse.",
        tr: "Windows, her parçayı yerleşik IMAPI2 motoruyla yazabiliyor; takılı medyayı ve boş alanı gösteriyor, yeniden yazılabilir diski kullanmadan önce hızlı veya tam silme yapabiliyor.",
      },
      {
        en: "Disc burning also has Linux (`xorriso`) and macOS (`drutil`) paths: the same disc-folder flow works outside Windows, including quick and full erase.",
        tr: "Disk yazma artık Linux (`xorriso`) ve macOS (`drutil`) yollarına da sahip: aynı disc klasörü akışı Windows dışında da çalışıyor, hızlı ve tam silme dahil.",
      },
      {
        en: "`efxlve-restore.exe` recovers an archive on a PC without the launcher and can check every block with `--verify`. Steam, Epic and Amazon games still need their client and an account that owns the game.",
        tr: "`efxlve-restore.exe`, launcher kurulu olmayan bir bilgisayarda arşivi geri açıyor ve `--verify` ile tüm blokları kontrol edebiliyor. Steam, Epic ve Amazon oyunları için istemci ve oyunu satın almış bir hesap hâlâ gerekli.",
      },
    ],
    improved: [
      {
        en: "A disc backup's other folders are found automatically, a finished backup can be verified immediately, and archive jobs keep the panel and their cancel button in place.",
        tr: "Disk yedeğinin diğer klasörleri otomatik bulunuyor, biten yedek hemen doğrulanabiliyor ve arşiv işleri sürerken panel ile iptal düğmesi yerinde kalıyor.",
      },
      {
        en: "The backup screen opens in the last used or another writable folder, prefers a connected USB drive over the game's install drive, and blocks the start button when the target cannot be written.",
        tr: "Yedekleme ekranı son kullanılan veya yazılabilir bir klasörde açılıyor, oyunun kurulu olduğu sürücü yerine takılı USB sürücüyü tercih ediyor ve hedefe yazılamıyorsa başlat düğmesini kilitliyor.",
      },
      {
        en: "Connected USB drives appear next to the target field, and the screen warns when the backup would sit on the same drive as the game.",
        tr: "Takılı USB sürücüler hedef alanının yanında görünüyor; yedek oyunla aynı sürücüye düşecekse ekran uyarıyor.",
      },
    ],
  },
  {
    version: "0.1.59",
    date: "2026-11-15",
    fixed: [
      {
        en: "Portable builds carry an existing Epic sign-in and installed games over from the normal config on first launch, so upgrading no longer asks for a new sign-in or a reinstall.",
        tr: "Portable sürümler ilk açılışta mevcut Epic oturumunu ve kurulu oyunları normal config klasöründen devralıyor; güncelleme artık yeniden giriş veya yeniden kurulum istemiyor.",
      },
      {
        en: "A portable build now reads and writes every Epic record inside its own folder, so a finished install is recognized as installed instead of offering another download.",
        tr: "Portable sürüm artık tüm Epic kayıtlarını kendi klasöründe okuyup yazıyor; biten kurulum tekrar indirme istemek yerine kurulu görünüyor.",
      },
      {
        en: "Opening a collection or closing a game page no longer freezes the launcher for a few seconds: the controller scan runs in the background and the game-page picture cache is released with the page.",
        tr: "Koleksiyon açmak veya oyun sayfasını kapatmak launcher'ı artık birkaç saniye dondurmuyor: kontrolcü taraması arka planda çalışıyor ve oyun sayfasının resim önbelleği sayfayla birlikte bırakılıyor.",
      },
    ],
  },
  {
    version: "0.1.58",
    date: "2026-11-15",
    added: [
      {
        en: "Manage now has a Repair button: it checks an installed Epic game and redownloads missing or corrupt files, including Fortnite's required content.",
        tr: "Manage artık bir Onar düğmesi sunuyor: kurulu Epic oyununu denetliyor, eksik veya bozuk dosyaları — Fortnite'ın zorunlu içeriği dahil — yeniden indiriyor.",
      },
    ],
    improved: [
      {
        en: "Fortnite's install options show the real required size and keep the core content when an optional pack is selected, so a finished download no longer leaves an unplayable copy.",
        tr: "Fortnite'ın kurulum seçenekleri gerçek zorunlu boyutu gösteriyor ve isteğe bağlı bir paket seçildiğinde çekirdek içeriği koruyor; böylece biten indirme oynanamaz bir kopya bırakmıyor.",
      },
      {
        en: "Epic downloads now name the real failure instead of reporting a broken install as finished; a resumed install keeps its folder and a base game is queued before its DLCs.",
        tr: "Epic indirmeleri artık bozuk bir kurulumu bitmiş gibi göstermek yerine gerçek hatayı söylüyor; yarım kalan kurulum kendi klasöründe devam ediyor ve taban oyun DLC'lerinden önce kuyruğa giriyor.",
      },
    ],
    fixed: [
      {
        en: "Fortnite installs and repairs keep the correct required files even when the install-options service is unreachable, and portable builds keep Epic sign-in and installed state inside the portable folder.",
        tr: "Kurulum seçenekleri servisine ulaşılamasa bile Fortnite kurulumu ve onarımı doğru zorunlu dosyaları kullanıyor; portable sürümler Epic oturumunu ve kurulu durumunu portable klasöründe tutuyor.",
      },
      {
        en: "The Epic library survives a failed third-party list, installed.json is protected by a backup, large uninstalls no longer freeze the launcher, and game-page logos stay when their CDN is blocked.",
        tr: "Epic kütüphanesi başarısız bir üçüncü taraf listesinden sonra da ayakta kalıyor, installed.json bir yedekle korunuyor, büyük kaldırmalar launcher'ı dondurmuyor ve oyun sayfası logoları CDN engelliyse de kalıyor.",
      },
    ],
  },
  {
    version: "0.1.57",
    date: "2026-11-14",
    added: [
      {
        en: "Steam achievement sets can be folded, and every DLC set now shows its own art.",
        tr: "Steam başarım setleri katlanabiliyor ve her DLC seti artık kendi görselini gösteriyor.",
      },
    ],
    improved: [
      {
        en: "Stage Mode has been retired. Full Screen Mode is now the only controller shell, with the same navigation, on-screen keyboard and haptics.",
        tr: "Sahne Modu kaldırıldı. Tam Ekran Modu artık tek kumanda kabuğu; gezinme, ekran klavyesi ve titreşim aynı şekilde çalışıyor.",
      },
    ],
    fixed: [
      {
        en: "The game page scrollbar no longer disappears behind theme backdrops.",
        tr: "Oyun sayfasının kaydırma çubuğu artık tema arka planlarının arkasında kaybolmuyor.",
      },
      {
        en: "Library covers keep their tilt and stay unclipped while the hover settles.",
        tr: "Kitaplık kapakları, hover otururken eğikliğini koruyor ve kırpılmıyor.",
      },
      {
        en: "Pinned collection tabs resize fluidly instead of overflowing the strip.",
        tr: "Sabitlenen koleksiyon sekmeleri şeritten taşmak yerine esnek şekilde yeniden boyutlanıyor.",
      },
    ],
  },
  {
    version: "0.1.56",
    date: "2026-11-13",
    added: [
      {
        en: "Full Screen Mode is now a couch shell: a controller top bar, a Start menu, an on-screen keyboard in any text field, and shoulder buttons for pages and tabs.",
        tr: "Tam Ekran Modu artık bir koltuk kabuğu: kontrolcü için üst çubuk, Başlat menüsü, her metin alanında ekran klavyesi ve sayfalar ile sekmeler için omuz tuşları.",
      },
      {
        en: "Collections can be pinned to the library tab strip. Three stay visible, the rest fold into a menu, and dragging reorders them.",
        tr: "Koleksiyonlar kitaplık sekme çubuğuna sabitlenebiliyor. Üç tanesi görünür kalıyor, kalanlar bir menüde toplanıyor ve sürükleyerek sıralanabiliyor.",
      },
    ],
    improved: [
      {
        en: "Download cards now show the current phase and keep a support log, and the launcher keeps your PC awake until the transfer finishes.",
        tr: "İndirme kartları artık geçerli aşamayı gösteriyor ve destek için bir günlük tutuyor; launcher indirme bitene kadar bilgisayarı uyanık tutuyor.",
      },
      {
        en: "The store filter button shows the selected store's logo in the same muted tone as the rest of the bar.",
        tr: "Mağaza filtresi düğmesi seçili mağazanın logosunu çubuğun geri kalanıyla aynı soluk tonda gösteriyor.",
      },
    ],
    fixed: [
      {
        en: "A GOG or Amazon download that stalls or is cancelled now recovers cleanly, names a full disk, and refuses a second install, verify or uninstall of the same game.",
        tr: "Takılan veya iptal edilen GOG ve Amazon indirmeleri artık temiz toparlanıyor, dolu diski açıkça söylüyor ve aynı oyun indirilirken ikinci bir kurulum, doğrulama veya kaldırmayı reddediyor.",
      },
    ],
  },
  {
    version: "0.1.55",
    date: "2026-11-12",
    fixed: [
      {
        en: "Updating a game directly in the Epic Games Launcher no longer leaves a pending update here; the installed build now follows the launcher's manifest.",
        tr: "Oyunu doğrudan Epic Games Launcher'dan güncellediğinde bu launcher artık güncelleme beklemeye devam etmiyor; kurulu build, launcher'ın manifestini takip ediyor.",
      },
      {
        en: "The platform suffix EGL appends to a build string no longer looks like a newer build, so a finished update stops offering itself again.",
        tr: "EGL'nin build metnine eklediği platform eki artık daha yeni bir build gibi görünmüyor; tamamlanan güncelleme kendini tekrar teklif etmiyor.",
      },
      {
        en: "An update that only removes files the Epic Games Launcher already deleted no longer ends with a false download failure.",
        tr: "Yalnızca Epic Games Launcher'ın zaten sildiği dosyaları temizleyen bir güncelleme artık sahte bir indirme hatasıyla bitmiyor.",
      },
    ],
  },
  {
    version: "0.1.54",
    date: "2026-11-12",
    improved: [
      {
        en: "The bandwidth limit now applies immediately while a download is running, and the field shows the equivalent in MB/s.",
        tr: "Bant genişliği sınırı indirme sürerken anında uygulanıyor ve alanın yanında MB/s karşılığı görünüyor.",
      },
    ],
    fixed: [
      {
        en: "Epic downloads no longer freeze at 100% or at a stalled percentage: the launcher restarts the transfer once and keeps the saved progress.",
        tr: "Epic indirmeleri artık %100'de veya ilerleme durduğunda takılı kalmıyor; launcher indirmeyi bir kez yeniden başlatıyor ve kaydedilen ilerlemeyi koruyor.",
      },
      {
        en: "Fortnite now starts Epic Online Services before launch, so parties and social features work on the first session instead of after a match.",
        tr: "Fortnite artık açılmadan önce Epic Online Services hizmetini başlatıyor; parti ve sosyal özellikler ilk oturumda çalışıyor, bir maç atmayı beklemiyor.",
      },
      {
        en: "Cancelling a GOG download no longer reports a false failure, pause and resume work on Linux and macOS, and only one GOG download runs at a time.",
        tr: "GOG indirmesi iptal edildiğinde artık sahte bir hata gösterilmiyor; Linux ve macOS'ta duraklat/devam çalışıyor ve aynı anda yalnızca bir GOG indirmesi çalışıyor.",
      },
      {
        en: "Queued downloads no longer take over the active download card, update list or Stage status, and custom launch arguments reach the game only once.",
        tr: "Kuyruğa alınan indirmeler artık aktif indirme kartını, güncelleme listesini veya Sahne durumunu ele geçirmiyor; özel başlatma parametreleri oyuna yalnızca bir kez gönderiliyor.",
      },
    ],
  },
  {
    version: "0.1.53",
    date: "2026-11-11",
    added: [
      {
        en: "Stage can now play your own background music: add an MP3, OGG, WAV, M4A, AAC, FLAC, OPUS or WEBM file and it stays on your computer.",
        tr: "Sahne artık kendi arka plan müziğini çalabiliyor: MP3, OGG, WAV, M4A, AAC, FLAC, OPUS veya WEBM dosyası ekleyin; dosya bilgisayarınızda kalır.",
      },
      {
        en: "Each game can have its own theme, with a menu track as the fallback.",
        tr: "Her oyunun kendi teması olabilir; oyunun teması yoksa menü parçası çalınır.",
      },
      {
        en: "Stage Settings lists imported tracks with Preview, Use for menu and a two-step Delete.",
        tr: "Sahne Ayarları, içe aktarılan parçaları Önizle, Menüde kullan ve iki aşamalı Sil ile listeler.",
      },
    ],
    improved: [
      {
        en: "Music crossfades between screens and quiets down while a game runs.",
        tr: "Müzik ekranlar arasında yumuşak geçiş yapıyor ve oyun çalışırken kısılıyor.",
      },
    ],
    fixed: [
      {
        en: "Empty audio files are refused, and deleting a track clears it from the menu and every game that used it.",
        tr: "Boş ses dosyaları reddediliyor ve bir parça silindiğinde menüden ve onu kullanan tüm oyunlardan kaldırılıyor.",
      },
    ],
  },
  {
    version: "0.1.52",
    date: "2026-11-10",
    fixed: [
      {
        en: "Missing cover art in Downloads, Hide games, Hide achievements and Recently Played.",
        tr: "İndirmeler, Oyunları gizle, Başarımları gizle ve Son oynananlar bölümlerinde eksik kapak görselleri düzeltildi.",
      },
      {
        en: "Games without a usable cover now show a placeholder instead of an empty tile.",
        tr: "Kullanılabilir kapağı olmayan oyunlar artık boş kutu yerine düzgün bir yer tutucu gösteriyor.",
      },
    ],
  },
  {
    version: "0.1.51",
    date: "2026-11-10",
    added: [
      {
        en: "Stage now has a home screen that feels like a console, with an original ambient soundtrack, a short boot animation and a calm idle screen for when you leave it on.",
        tr: "Sahne artık konsol hissi veren bir ana ekrana sahip: özgün bir ortam müziği, kısa bir açılış animasyonu ve açık bıraktığında sakin bir bekleme ekranı.",
      },
      {
        en: "You can now control the music, boot animation and idle screen from Stage Settings.",
        tr: "Müzik, açılış animasyonu ve bekleme ekranını artık Sahne Ayarları'ndan kontrol edebilirsin.",
      },
    ],
    improved: [
      {
        en: "Steam Deck and other handhelds get a 1280 × 800 layout with larger touch targets, and Stage opens by default.",
        tr: "Steam Deck ve diğer el konsollarına daha büyük dokunma hedefleriyle 1280 × 800 düzeni geldi; Sahne varsayılan olarak açılıyor.",
      },
      {
        en: "Mouse and keyboard navigation is calmer: hovering no longer changes the selected game, and the hints follow the input you use.",
        tr: "Fare ve klavye ile gezinme daha sakin: hover artık seçili oyunu değiştirmiyor ve ipuçları kullandığın girişe göre güncelleniyor.",
      },
    ],
    fixed: [
      {
        en: "Fixed stuttering on TV-sized screens.",
        tr: "TV boyutundaki ekranlardaki takılmalar giderildi.",
      },
      {
        en: "Fixed the dark line at the top of Stage and the seam in the background art.",
        tr: "Sahne'nin üstündeki koyu çizgi ve arka plan görselindeki dikiş giderildi.",
      },
    ],
  },
  {
    version: "0.1.50",
    date: "2026-11-09",
    added: [
      {
        en: "Stage Mode (experimental): a controller-first full-screen shell with a cinematic home, a cover shelf that previews the focused game, a programme page for each title, a bottom quick menu and an on-screen keyboard. Both Stage and the classic Full Screen Mode remain available, and Stage is labelled EXPERIMENTAL in the title bar and in Settings.",
        tr: "Sahne Modu (deneysel): sinematik bir ana ekran, odaktaki oyunu önizleyen kapak rafı, her oyun için bir program sayfası, alttan açılan hızlı menü ve ekran klavyesi olan kumanda odaklı tam ekran bir kabuk. Hem Sahne hem de klasik Tam Ekran Modu kullanılabilir; Sahne, başlık çubuğunda ve Ayarlar'da DENEYSEL olarak işaretlenir.",
      },
      {
        en: "Stage's launch curtain, white spotlight focus, in-place game preview and staged page transitions; the animations respect reduced motion.",
        tr: "Sahne'nin başlatma perdesi, beyaz spot odak efekti, yerinde oyun önizlemesi ve sahneli sayfa geçişleri; animasyonlar hareketi azalt ayarına uyar.",
      },
      {
        en: "Stage has its own settings screen: text size, TV safe area, optional synthesised feedback sounds and controller haptics, controller status, launch preferences and the experimental notes.",
        tr: "Sahne'nin kendi ayar ekranı var: yazı boyutu, TV güvenli alanı, isteğe bağlı sentez geri bildirim sesleri ve kumanda titreşimi, kumanda durumu, açılış tercihleri ve deneysel notlar.",
      },
      {
        en: "The Stage game page has a full achievement browser with all/unlocked/locked filters, hidden-achievement handling, rarity, XP and unlock dates. Collections appear on Home and as a library filter, Extras shows a stills viewer, and cloud-save backup is one button away.",
        tr: "Sahne oyun sayfasında tümü/açılan/kilitli filtreleri, gizli başarım davranışı, nadirlik, XP ve açılma tarihleriyle tam bir başarım tarayıcısı var. Koleksiyonlar ana ekranda ve kütüphane filtresinde görünüyor, Ekstralar kare görüntüleyicisini gösteriyor ve bulut kayıt yedeği tek tuş uzaklıkta.",
      },
      {
        en: "Downloads can reorder the queue from the couch, and Stage loads as its own lazy chunk instead of riding in the desktop bundle.",
        tr: "İndirmeler kuyruğu koltuktan yeniden sıralanabiliyor ve Sahne masaüstü paketinde taşınmak yerine kendi tembel parçası olarak yükleniyor.",
      },
    ],
    improved: [
      {
        en: "The install dialog now takes controller focus immediately and starts on its install button.",
        tr: "Kurulum penceresi artık kumanda odağını hemen alıyor ve kurulum butonunda başlıyor.",
      },
      {
        en: "The Stage shell is a separate lazy chunk: the desktop bundle no longer parses the controller screens, and the first Stage entry pays one short import.",
        tr: "Sahne kabuğu ayrı bir tembel parça: masaüstü paketi kumanda ekranlarını artık ayrıştırmıyor ve ilk Sahne girişi kısa bir içe aktarma bedeli ödüyor.",
      },
    ],
    fixed: [
      {
        en: "Refreshing the library no longer hides the collection tabs when the Epic launcher has no categories to import; the saved collections stay on screen.",
        tr: "Kütüphaneyi yenilemek, Epic başlatıcısında içe aktarılacak kategori yokken koleksiyon sekmelerini artık gizlemiyor; kayıtlı koleksiyonlar ekranda kalıyor.",
      },
      {
        en: "The A–Z rail now jumps on the first click or tap instead of waiting for a drag, and in a paginated library it switches to the page that holds the letter.",
        tr: "A–Z rayı artık sürüklemeyi beklemeden ilk tıklamada veya dokunuşta ilgili harfe atlıyor; sayfalı kütüphanede harfin bulunduğu sayfaya geçiyor.",
      },
      {
        en: "Custom cover, hero and logo saves first shrink the oversized images left by older builds, so a full storage quota no longer rejects the new image, and repeated Save clicks cannot queue several full repaints.",
        tr: "Özel kapak, hero ve logo kaydederken eski sürümlerden kalan büyük görseller önce küçültülüyor; dolu depolama kotası yeni görseli artık reddetmiyor ve art arda Kaydet tıklamaları birkaç tam yeniden çizimi kuyruğa almıyor.",
      },
      {
        en: "Open menus and dialog backdrops follow the game-art backdrop with a heavy iOS-style blur; themed menus and the collections sheet blend their own surface colour down to glass instead of a flat panel, so library row titles no longer read through them.",
        tr: "Oyun görseli arka planı açıkken açılır menüler ve iletişim kutularının arka planı iOS tarzı güçlü bir bulanıklık kullanıyor; temalı menüler ve koleksiyon paneli düz panel yerine kendi renklerinden cam bir yüzeye dönüşüyor ve arkalarındaki kütüphane satır başlıkları artık okunmuyor.",
      },
      {
        en: "A custom game with only a portrait cover fills its game-page banner with the blurred cover instead of showing a narrow portrait strip.",
        tr: "Yalnızca dikey kapağı olan özel oyunlar, oyun sayfası banner'ında ince bir dikey şerit yerine bulanık kapağın tamamını gösteriyor.",
      },
      {
        en: "The library page header no longer ghosts through the translucent game page when the game-art backdrop is on.",
        tr: "Oyun görseli arka planı açıkken kütüphane sayfa başlığı, yarı saydam oyun sayfasının arkasından hayalet gibi görünmüyor.",
      },
      {
        en: "The release calendar's Epic Games button opens the store's real search page instead of a dead search route, and store rows without a confirmed listing are labelled \"Search on …\" with a magnifier instead of looking like the game is sold there.",
        tr: "Çıkış takvimindeki Epic Games düğmesi, ölü bir arama adresi yerine mağazanın gerçek arama sayfasını açıyor; doğrulanmış mağaza bağlantısı olmayan satırlar ise oyun orada satılıyormuş gibi görünmek yerine büyüteç ve \"arama\" etiketi taşıyor.",
      },
      {
        en: "Stage uses the real Spotify mark instead of a music note, and the Spotify and Discord marks follow the theme's text colour rather than their brand colours.",
        tr: "Sahne, müzik notası yerine gerçek Spotify logosunu kullanıyor; Spotify ve Discord işaretleri marka renkleri yerine temanın metin rengini izliyor.",
      },
      {
        en: "Stage Settings no longer repeats the experimental label above the title or in a footer note.",
        tr: "Sahne Ayarları, deneysel etiketi başlığın üstünde ve alt bilgide tekrar etmiyor.",
      },
    ],
  },
  {
    version: "0.1.49",
    date: "2026-11-08",
    added: [
      {
        en: "Five hand-drawn themes — Quarantine Protocol, Synthetic Soul, Ashen Sanctum, Resonance Core and Autumn Homestead — each with its own vector scene, palette and type treatment.",
        tr: "Beş el çizimi tema eklendi — Quarantine Protocol, Synthetic Soul, Ashen Sanctum, Resonance Core ve Autumn Homestead; her birinin kendi vektör sahnesi, paleti ve tipografisi var.",
      },
      {
        en: "Downloads settings has a bandwidth limit that caps Epic Games downloads to a chosen Mbit/s; 0 keeps them unlimited.",
        tr: "İndirmeler ayarlarına bant genişliği sınırı eklendi; Epic Games indirmelerini seçilen Mbit/s değerine sabitliyor, 0 sınırsız bırakıyor.",
      },
    ],
    improved: [
      {
        en: "Theme scrollbars stay visible on dark scenes, duplicating a theme keeps its exact tokens, and the scene art no longer carries third-party marks.",
        tr: "Tema kaydırma çubukları koyu sahnelerde görünür kalıyor, bir temayı kopyalamak birebir tokenlarını koruyor ve sahne görselleri artık üçüncü taraf işaretleri taşımıyor.",
      },
    ],
    fixed: [
      {
        en: "A game that is already installed now counts as meeting its disk-space requirement instead of asking for the same space again.",
        tr: "Zaten kurulu bir oyun, aynı alanı yeniden istemek yerine disk alanı gereksinimini karşılamış sayılıyor.",
      },
      {
        en: "Custom cover, hero and logo images are downscaled and re-encoded before saving, so a large photo no longer fills the storage quota and silently stops the save.",
        tr: "Özel kapak, hero ve logo görselleri kaydedilmeden önce küçültülüp yeniden kodlanıyor; büyük bir fotoğraf artık depolama kotasını doldurup kaydı sessizce durdurmuyor.",
      },
    ],
  },
  {
    version: "0.1.48",
    date: "2026-11-08",
    added: [
      {
        en: "The library has a discovery layout: transparent game logos, a blurred game-art backdrop behind the shell, an A–Z rail, and sorting by natural name, franchise, release year or review score.",
        tr: "Kütüphaneye keşif düzeni geldi: şeffaf oyun logoları, kabuğun arkasında bulanık oyun görseli, A–Z rayı ve doğal ad, seri, çıkış yılı ya da inceleme puanına göre sıralama.",
      },
      {
        en: "Genre filters and grouping use canonical IGDB and store genres, so the same game lands in the same group across every store.",
        tr: "Tür filtreleri ve gruplama kanonik IGDB ve mağaza türlerini kullanıyor; aynı oyun tüm mağazalarda aynı grupta yer alıyor.",
      },
      {
        en: "A verified upscaler DLL manager on the Manage panel: scan a game's DLSS, FSR and XeSS files, swap in a signed catalog build or a local DLL, update every outdated file at once, and restore the original `.dlsss` backup.",
        tr: "Manage panelinde doğrulanmış upscaler DLL yöneticisi: oyunun DLSS, FSR ve XeSS dosyalarını tarayın, imzalı katalog sürümü ya da yerel bir DLL ile değiştirin, eski dosyaların tümünü tek seferde güncelleyin ve orijinal `.dlsss` yedeğini geri yükleyin.",
      },
      {
        en: "Full Screen Mode has a master switch in Settings; when it is off, no controller, shortcut or title-bar button can enter it.",
        tr: "Tam Ekran Modu'nun Ayarlar'da ana anahtarı var; kapalıyken hiçbir gamepad, kısayol ya da başlık çubuğu butonu moda giremiyor.",
      },
    ],
    improved: [
      {
        en: "Library filters moved into the page header next to the custom-game buttons, and the filter panel opens at the root so it is never clipped.",
        tr: "Kütüphane filtreleri sayfa başlığına, özel oyun butonlarının yanına taşındı; filtre paneli kökte açılıyor ve artık kırpılmıyor.",
      },
      {
        en: "The customize images modal is cleaner: logo, cover and hero controls are grouped, and the preview keeps its proportions.",
        tr: "Görselleri özelleştir modalı sadeleşti: logo, kapak ve hero kontrolleri gruplandı ve önizleme oranını koruyor.",
      },
      {
        en: "The compact library list has its own density menu, and store names stay visible in it.",
        tr: "Kompakt kütüphane listesinin kendi yoğunluk menüsü var ve mağaza adları görünür kalıyor.",
      },
      {
        en: "The Epic store chrome uses one dark surface, and store and sort filter buttons pick up theme-aware backgrounds.",
        tr: "Epic mağaza kabuğu tek koyu yüzey kullanıyor; mağaza ve sıralama filtre butonları temaya uyumlu arka plan alıyor.",
      },
    ],
    fixed: [
      {
        en: "Launcher updates retry after a failed download, and the release workflow publishes only after every asset and `latest.json` exists.",
        tr: "Launcher güncellemeleri başarısız indirmeden sonra yeniden deniyor; sürüm iş akışı ancak tüm dosyalar ve `latest.json` hazır olduğunda yayınlıyor.",
      },
      {
        en: "Steam client-list games stay in the library when the Steam client is closed, and the app field the client list returns is read correctly.",
        tr: "Steam istemcisi kapalıyken istemci listesindeki oyunlar kütüphanede kalıyor ve istemci listesinin döndürdüğü app alanı doğru okunuyor.",
      },
      {
        en: "A saved logo layout now applies to every store copy of a game, and saving an existing logo with an adjusted layout no longer fails.",
        tr: "Kaydedilen logo düzeni oyunun tüm mağaza kopyalarına uygulanıyor; mevcut bir logoyu ayarlanmış düzenle kaydetmek artık hata vermiyor.",
      },
    ],
  },
  {
    version: "0.1.47",
    date: "2026-11-07",
    added: [
      {
        en: "The library toolbar has a Grid density menu: Auto, Compact, Standard, Large and Extra large. The grid updates live, and the choice is remembered per device.",
        tr: "Kütüphane araç çubuğuna Grid yoğunluğu menüsü eklendi: Auto, Compact, Standard, Large ve Extra large. Grid anında güncelleniyor ve seçim cihaz başına hatırlanıyor.",
      },
    ],
    improved: [
      {
        en: "The game page card order in Settings is a compact card with icons, clearer move buttons and a reset footer.",
        tr: "Ayarlar'daki oyun sayfası kart sırası artık ikonlu, kompakt bir kart; taşıma butonları ve sıfırlama alanı daha net.",
      },
    ],
    fixed: [
      {
        en: "Steam free licenses claimed but never launched (Destiny 2 and similar titles) now come from the Steam client's own app list, so a download is no longer needed to make them appear.",
        tr: "Hiç başlatılmadan hesaba eklenen ücretsiz Steam lisansları (Destiny 2 gibi) artık Steam istemcisinin kendi uygulama listesinden geliyor; görünmeleri için indirme başlatmak gerekmiyor.",
      },
      {
        en: "The Cloud notification tab lists only backup and restore events; system and launcher-update rows no longer leak into it. The four notification tabs are equal width.",
        tr: "Cloud bildirim sekmesi yalnızca yedekleme ve geri yükleme olaylarını listeliyor; sistem ve launcher güncelleme satırları artık buraya sızmıyor. Dört bildirim sekmesi eşit genişlikte.",
      },
    ],
  },
  {
    version: "0.1.46",
    date: "2026-11-06",
    added: [
      {
        en: "Cloud-save backup and restore events now have their own notification tab with a full history.",
        tr: "Bulut kayıt yedekleme ve geri yükleme olayları artık tam geçmişiyle kendi bildirim sekmesinde görünüyor.",
      },
    ],
    fixed: [
      {
        en: "Steam games claimed for free without being launched (Destiny 2 and similar \"Add to Library\" titles) now appear in the library, along with profile-limited apps Steam hides by default.",
        tr: "Başlatılmadan kütüphaneye eklenen ücretsiz Steam oyunları (Destiny 2 gibi) ve Steam'in varsayılan olarak gizlediği profil kısıtlı uygulamalar artık kütüphanede görünüyor.",
      },
      {
        en: "Steam achievement icons load again with a Web API key: absolute icon URLs are no longer prefixed with the CDN path a second time.",
        tr: "Web API anahtarı tanımlıyken Steam başarım ikonları yeniden yükleniyor; tam ikon adreslerine artık ikinci kez CDN yolu eklenmiyor.",
      },
      {
        en: "The main window remembers its size across restarts.",
        tr: "Ana pencere yeniden başlatmalarda boyutunu hatırlıyor.",
      },
      {
        en: "Update notifications no longer list games that have been uninstalled.",
        tr: "Güncelleme bildirimleri artık kaldırılmış oyunları listelemiyor.",
      },
      {
        en: "The store loading screen stays on the storefront its tab opens.",
        tr: "Mağaza yükleme ekranı, sekmesinin açtığı mağazada kalıyor.",
      },
      {
        en: "The Ubisoft store stays signed in after its in-page login.",
        tr: "Ubisoft mağazası sayfa içi girişten sonra oturumunu koruyor.",
      },
    ],
  },
  {
    version: "0.1.45",
    date: "2026-11-06",
    fixed: [
      {
        en: "Store sign-ins survive a restart: recovering the WebView2 profile now clears only its caches, so store cookies and local storage stay in place.",
        tr: "Mağaza oturumları yeniden başlatmada korunuyor: WebView2 profili kurtarılırken artık yalnızca önbellekler temizleniyor; mağaza çerezleri ve yerel depolama yerinde kalıyor.",
      },
      {
        en: "The Steam store profile lives in local app data, so a roaming Windows profile or logoff no longer drops its sign-in.",
        tr: "Steam mağaza profili yerel uygulama verisinde tutuluyor; dolaşan Windows profili veya oturum kapatma artık girişi düşürmüyor.",
      },
      {
        en: "If the old profile had already been reset, sign in to the stores once after this update; later restarts keep the session.",
        tr: "Eski profil daha önce sıfırlandıysa bu güncellemeden sonra mağazalara bir kez giriş yapın; sonraki yeniden başlatmalar oturumu korur.",
      },
    ],
  },
  {
    version: "0.1.44",
    date: "2026-11-05",
    added: [
      {
        en: "A release calendar now tracks upcoming PC games: a monthly grid, a featured release, poster cards, a most-anticipated list, store links, search and keyboard month switching.",
        tr: "Çıkış takvimi yaklaşan PC oyunlarını izliyor: aylık ızgara, öne çıkan oyun, poster kartları, en çok beklenenler listesi, mağaza bağlantıları, arama ve klavyeyle ay geçişi.",
      },
      {
        en: "Releases can be followed and kept in a shortlist; followed days are marked in the mini calendar, a reminder opens the release, and a notification arrives when a followed game launches.",
        tr: "Çıkışlar takip edilip kısa listeye alınabiliyor; takip edilen günler mini takvimde işaretleniyor, hatırlatma çıkışı açıyor ve takip edilen oyun çıktığında bildirim geliyor.",
      },
      {
        en: "Cloud save restores show which files will be overwritten before a local backup is applied or a one-use cloud token is spent, and local backups are verified first.",
        tr: "Bulut kayıt geri yüklemeleri, yerel yedek uygulanmadan veya tek kullanımlık bulut anahtarı harcanmadan önce hangi dosyaların üzerine yazılacağını gösteriyor; yerel yedekler önce doğrulanıyor.",
      },
      {
        en: "The game page gains store links, a one-click invisibility toggle and reorderable cards.",
        tr: "Oyun sayfasına mağaza bağlantıları, tek tıkla görünmezlik anahtarı ve yeniden sıralanabilir kartlar eklendi.",
      },
      {
        en: "Notes open in tabs, deleted notes can be restored, and a restore is blocked while the game is running.",
        tr: "Notlar sekmelerde açılıyor, silinen notlar geri yüklenebiliyor ve oyun çalışırken geri yükleme engelleniyor.",
      },
      {
        en: "Profile exports can be protected with a password, and the profile charts daily play activity.",
        tr: "Profil dışa aktarımları parola ile korunabiliyor ve profil günlük oyun etkinliğini grafik olarak gösteriyor.",
      },
      {
        en: "The download queue can put the PC to sleep or shut it down when the queue finishes.",
        tr: "İndirme kuyruğu bittiğinde PC'yi uykuya alabiliyor veya kapatabiliyor.",
      },
      {
        en: "Steam games get an account and offline launch mode; game moves can be staged in batches with recovery.",
        tr: "Steam oyunlarına hesap ve çevrimdışı başlatma modu eklendi; oyun taşımaları toplu olarak hazırlanıp kurtarmayla uygulanabiliyor.",
      },
      {
        en: "Any browser tab can be sent to the corner player, and the command palette now reaches every visible page, including upcoming releases and cloud backup settings.",
        tr: "Herhangi bir tarayıcı sekmesi köşe oynatıcısına gönderilebiliyor; komut paleti yaklaşan çıkışlar ve bulut yedekleme ayarları dahil her görünür sayfaya ulaşıyor.",
      },
    ],
    improved: [
      {
        en: "Cloud saves find save folders through the Ludusavi index, offer detected sync folders as one-click picks, skip unchanged uploads and resolve backups through logical profile roots.",
        tr: "Bulut yedekleri kayıt klasörlerini Ludusavi diziniyle buluyor, algılanan senkron klasörlerini tek tıkla seçenek olarak sunuyor, değişmeyen yüklemeleri atlıyor ve yedekleri mantıksal profil kökleri üzerinden çözüyor.",
      },
      {
        en: "Settings > Integrations paints from local data first; the Ubisoft ownership probe fills its row in the background instead of holding the page.",
        tr: "Ayarlar > Entegrasyonlar önce yerel verilerle çiziliyor; Ubisoft sahiplik taraması sayfayı bekletmek yerine kendi satırını arka planda dolduruyor.",
      },
      {
        en: "Cloud save provider fields share the same size across folder, Google Drive, WebDAV and rclone.",
        tr: "Bulut yedekleme sağlayıcı alanları klasör, Google Drive, WebDAV ve rclone arasında aynı boyutu kullanıyor.",
      },
      {
        en: "A download's finish action now waits for verification instead of racing it.",
        tr: "İndirme bitiş eylemi doğrulamayla yarışmak yerine doğrulamayı bekliyor.",
      },
    ],
    fixed: [
      {
        en: "White and Gloss themes: the calendar search field no longer draws a second border and focus ring inside its wrapper, and store marks are readable on light surfaces.",
        tr: "Beyaz ve Gloss temaları: takvim arama alanı sarıcısının içinde ikinci bir kenarlık ve odak halkası çizmiyor; mağaza logoları açık yüzeylerde okunabiliyor.",
      },
      {
        en: "A restore preview now targets the same folder the restore actually writes.",
        tr: "Geri yükleme önizlemesi artık geri yüklemenin gerçekten yazdığı klasörü hedefliyor.",
      },
      {
        en: "Followed release reminders fire once per release, month-only dates are localized, and focus returns to the same row after following.",
        tr: "Takip edilen çıkış hatırlatmaları her çıkış için bir kez gösteriliyor, yalnızca ay içeren tarihler yerelleştiriliyor ve takip sonrası odak aynı satıra dönüyor.",
      },
      {
        en: "The held store window stays behind confirm dialogs, and power countdowns remain visible.",
        tr: "Bekletilen mağaza penceresi onay pencerelerinin arkasında kalıyor ve güç geri sayımları görünür kalıyor.",
      },
      {
        en: "Launcher update rows moved to the System tab.",
        tr: "Başlatıcı güncelleme satırları Sistem sekmesine taşındı.",
      },
    ],
  },
  {
    version: "0.1.43",
    date: "2026-11-05",
    added: [
      {
        en: "The direct install dialog offers a one-click handoff to the official client: Install with Ubisoft Connect or Install with EA App.",
        tr: "Doğrudan kurulum penceresi resmi istemciye tek tıkla devretme sunuyor: Ubisoft Connect ile kur veya EA App ile kur.",
      },
    ],
    improved: [
      {
        en: "Ubisoft achievements and earned progress now load for games that are not installed, including progress earned on another PC.",
        tr: "Ubisoft başarımları ve kazanılmış ilerleme, kurulu olmayan oyunlar için de yükleniyor; başka bir PC'de kazanılan ilerleme dahil.",
      },
      {
        en: "The Ubisoft library is built from the PC entitlement list, so store claims the client cannot install no longer appear as owned games.",
        tr: "Ubisoft kütüphanesi PC sahiplik listesinden oluşturuluyor; istemcinin kuramadığı mağaza hakları artık sahip olunan oyun olarak görünmüyor.",
      },
      {
        en: "Ubisoft service connections now answer keep-alive pushes and retry a dropped socket once, so probes, installs and cloud saves survive a transient close.",
        tr: "Ubisoft servis bağlantıları keep-alive yanıtı veriyor ve düşen soketi bir kez yeniden deniyor; tarama, kurulum ve bulut kayıtları geçici kopmalarda çalışmaya devam ediyor.",
      },
    ],
    fixed: [
      {
        en: "Installing or opening a Ubisoft game no longer signs the user out of Ubisoft Connect: the launcher stops rotating the session while the client is running.",
        tr: "Bir Ubisoft oyununu kurmak veya açmak artık kullanıcıyı Ubisoft Connect'ten çıkarmıyor: istemci açıkken launcher oturumu döndürmüyor.",
      },
      {
        en: "Ownership requests now carry the profile ticket and session id, so a direct install no longer stops with a closed service connection.",
        tr: "Sahiplik istekleri artık profil bileti ve oturum kimliğini taşıyor; doğrudan kurulum kapalı servis bağlantısıyla durmuyor.",
      },
      {
        en: "A TLS socket reset is retried once and reported as a normal connection close instead of a raw rustls error.",
        tr: "TLS soket kopması bir kez yeniden deneniyor ve ham rustls hatası yerine normal bağlantı kapanması olarak bildiriliyor.",
      },
      {
        en: "A store claim without a PC licence no longer appears in the Ubisoft library.",
        tr: "PC lisansı olmayan bir mağaza hakkı artık Ubisoft kütüphanesinde görünmüyor.",
      },
    ],
  },
  {
    version: "0.1.42",
    date: "2026-10-30",
    added: [
      {
        en: "The overlay has a per-app audio mixer: every session on the default output gets its own volume and mute, with process icons, a master bus, named mix presets and a switch for the default output device.",
        tr: "Kaplama artık uygulama bazlı bir ses mikseri sunuyor: varsayılan çıkıştaki her oturum kendi ses düzeyine ve sessize alma denetimine sahip; süreç ikonları, ana kanal, adlandırılmış karışım ön ayarları ve varsayılan çıkış cihazını değiştirme de eklendi.",
      },
      {
        en: "A tactical crosshair can be drawn over the game, with its own hotkey, per-game profiles and a live preview while its sliders move.",
        tr: "Oyunun üzerine kendi kısayolu, oyun bazlı profilleri ve kaydırıcıları hareket ederken canlı önizlemesi olan bir nişangah çizilebiliyor.",
      },
      {
        en: "Pinned widgets stay over the game as a click-through ghost HUD after the panel closes, and every card sets its own opacity.",
        tr: "Sabitlenen bileşenler panel kapandıktan sonra oyunun üzerinde tıklamaları geçiren bir hayalet HUD olarak kalıyor ve her kart kendi saydamlığını ayarlıyor.",
      },
      {
        en: "The native HUD switches between minimal, compact and full layouts, moves to any corner and picks its text colour.",
        tr: "Yerleşik HUD minimal, kompakt ve tam düzenler arasında geçiyor, dört köşeden birine taşınıyor ve metin rengini seçiyor.",
      },
      {
        en: "The HUD and the Performance tab show 1% and 0.1% frame-time lows, plot the recent frame times as a graph, and read CPU and GPU temperatures plus CPU and GPU power.",
        tr: "HUD ve Performans sekmesi %1 ve %0,1 kare süresi düşüklerini gösteriyor, son kare sürelerini grafik olarak çiziyor ve CPU ile GPU sıcaklıklarının yanı sıra CPU ve GPU gücünü okuyor.",
      },
      {
        en: "Clips record at 60 and 120 fps through DXGI Desktop Duplication into H.264 + AAC MP4 files, and MP4 clips get a thumbnail, a frame grab, their duration, trimming and joining.",
        tr: "Klipler 60 ve 120 fps'te DXGI Desktop Duplication ile H.264 + AAC MP4 dosyaları olarak kaydediliyor; MP4 kliplere küçük resim, kare yakalama, süre, kırpma ve birleştirme eklendi.",
      },
      {
        en: "A store page can shrink into a click-through picture-in-picture player that moves between monitor corners and stays open over the game.",
        tr: "Bir mağaza sayfası, monitör köşeleri arasında taşınan ve oyunun üzerinde açık kalan, tıklamaları geçiren bir resim içinde resim oynatıcısına küçülebiliyor.",
      },
      {
        en: "The launcher and the overlay note editors accept pasted images, and a pasted image can be replaced or removed later.",
        tr: "Launcher ve kaplama not düzenleyicileri yapıştırılan görselleri kabul ediyor; yapıştırılan bir görsel sonradan değiştirilebiliyor veya kaldırılabiliyor.",
      },
      {
        en: "The Achievements widget now holds the tracked section, pins up to three locked achievements into the ghost HUD, refreshes while it is open and filters by all, unlocked, locked, near and hidden.",
        tr: "Başarımlar bileşeni artık izlenen bölümü içeriyor, en fazla üç kilitli başarımı hayalet HUD'a sabitliyor, açıkken kendini yeniliyor ve tümü, açılan, kilitli, yakın ve gizli olarak filtreliyor.",
      },
      {
        en: "Downloads pause while a game runs by default, the active download card opens the game page, and an achievement can be tracked straight from the list.",
        tr: "İndirmeler varsayılan olarak bir oyun çalışırken duraklıyor, etkin indirme kartı oyun sayfasını açıyor ve bir başarım doğrudan listeden izlenebiliyor.",
      },
    ],
    improved: [
      {
        en: "The audio mixer's device and preset selects can be reached with a controller.",
        tr: "Ses mikserinin cihaz ve ön ayar seçimlerine oyun koluyla erişilebiliyor.",
      },
      {
        en: "Note images are stored as files under the app data folder instead of inline data URLs; older notes migrate on their next read.",
        tr: "Not görselleri satır içi data URL'leri yerine uygulama verisi klasöründe dosya olarak saklanıyor; eski notlar bir sonraki okumada taşınıyor.",
      },
      {
        en: "The overlay's new strings are translated into every language the launcher ships.",
        tr: "Kaplamanın yeni metinleri launcher'ın sunduğu her dile çevrildi.",
      },
    ],
    fixed: [
      {
        en: "Remastered releases stay separate games in the library instead of merging with the original.",
        tr: "Yeniden düzenlenmiş sürümler orijinalle birleşmek yerine kütüphanede ayrı oyun olarak kalıyor.",
      },
      {
        en: "A closed game no longer shows as running when a bundled launcher under Redistributables carries the same name.",
        tr: "Redistributables altındaki paketlenmiş bir launcher aynı adı taşıdığında kapalı bir oyun artık çalışıyor görünmüyor.",
      },
      {
        en: "Restarting into an update keeps the webview profile, so store sign-ins and page state survive.",
        tr: "Güncellemeyle yeniden başlatmak webview profilini koruyor; mağaza oturumları ve sayfa durumu kaybolmuyor.",
      },
      {
        en: "A download that auto-paused for a game resumes after a manual stop.",
        tr: "Oyun sırasında otomatik duraklayan bir indirme, elle durdurulduktan sonra devam ediyor.",
      },
      {
        en: "The Stop action stays visible while a game is running.",
        tr: "Bir oyun çalışırken Durdur düğmesi görünür kalıyor.",
      },
      {
        en: "The empty achievement tracker hides itself, earned achievements unpin, and hidden achievements appear inline in the list.",
        tr: "Boş başarım izleyicisi gizleniyor, açılan başarımlar sabitlemeden çıkıyor ve gizli başarımlar listede satır içinde görünüyor.",
      },
      {
        en: "The library stays hidden under an open game page, which now shows a scrollbar on its right edge.",
        tr: "Açık bir oyun sayfasının altında kütüphane gizli kalıyor; oyun sayfası artık sağ kenarında bir kaydırma çubuğu gösteriyor.",
      },
    ],
  },
  {
    version: "0.1.41",
    date: "2026-10-30",
    improved: [
      {
        en: "Collections now follow the active theme: the gallery and the collection editor use the same surfaces and text colours as every other dialog, including Gloss.",
        tr: "Koleksiyonlar artık etkin temayı izliyor: galeri ve koleksiyon düzenleyici, Parlak Cam dahil diğer tüm pencerelerle aynı yüzey ve metin renklerini kullanıyor.",
      },
      {
        en: "The library header no longer shows a forward button; Alt+Right still moves forward in the history.",
        tr: "Kütüphane başlığında artık ileri düğmesi yok; Alt+Sağ Ok geçmişte ilerlemeye devam ediyor.",
      },
    ],
    fixed: [
      {
        en: "Achievement notifications no longer block clicks while the card is on screen; the mouse passes through to the window below, in the launcher and in games.",
        tr: "Başarım bildirimleri kart görünürken artık tıklamaları engellemiyor; fare launcher'da ve oyunlarda alttaki pencereye geçiyor.",
      },
    ],
  },
  {
    version: "0.1.40",
    date: "2026-10-29",
    items: [
      {
        en: "Library cards now name the other stores that own the same game, with short labels such as Epic · Steam; a +N count covers the rest.",
        tr: "Kütüphane kartları aynı oyuna sahip diğer mağazaları da gösteriyor: Epic · Steam gibi kısa adlar kullanılıyor, kalanlar için +N sayacı var.",
      },
      {
        en: "Achievement notifications now colour the card by trophy tier by default: bronze, silver, gold, ultra rare and platinum each get their own palette. Classic gold and the other themes remain available.",
        tr: "Başarım bildirimleri artık varsayılan olarak kupa seviyesine göre renkleniyor: bronz, gümüş, altın, ultra nadir ve platin kendi paletini kullanıyor. Klasik altın ve diğer temalar seçilebilir kalıyor.",
      },
    ],
    improved: [
      {
        en: "Library covers use their full 2:3 aspect ratio in the grid and in the cover picker preview, so the artwork is no longer cropped.",
        tr: "Kütüphane kapakları ızgarada ve kapak seçici önizlemesinde tam 2:3 oranını kullanıyor; görseller artık kırpılmıyor.",
      },
      {
        en: "Changing a custom cover or a custom game's artwork updates the library card immediately, without switching tabs.",
        tr: "Özel kapak veya özel oyun görseli değiştirildiğinde kütüphane kartı sekme değiştirmeden hemen güncelleniyor.",
      },
      {
        en: "An unavailable copy keeps its play chip as a red warning with an exclamation icon instead of hiding the button.",
        tr: "Erişilemeyen kopyanın oynat düğmesi kaybolmak yerine kırmızı uyarı ve ünlem ikonuyla duruyor.",
      },
      {
        en: "The update status line now shows the same percentage as the progress bar and the badge.",
        tr: "Güncelleme durum satırı artık ilerleme çubuğu ve rozetle aynı yüzdeyi gösteriyor.",
      },
      {
        en: "EOS-only store games now label their achievement source as Steam definitions instead of Epic Games.",
        tr: "Yalnızca EOS kullanan mağaza oyunları başarım kaynağını Epic Games yerine Steam tanımları olarak gösteriyor.",
      },
    ],
    fixed: [
      {
        en: "The Xbox store no longer reloads a few seconds after it opens; its localized all-games page is treated as the storefront home.",
        tr: "Xbox mağazası açıldıktan birkaç saniye sonra artık yenilenmiyor; yerelleştirilmiş tüm oyunlar sayfası mağaza ana sayfası olarak kabul ediliyor.",
      },
      {
        en: "The feedback dialog no longer opens on every launch after a normal exit or an update; it only appears after an early crash.",
        tr: "Geri bildirim penceresi normal kapanış veya güncellemeden sonra her açılışta çıkmıyor; yalnızca erken bir çöküşten sonra açılıyor.",
      },
      {
        en: "The list view no longer repeats the store name under the title or the Unavailable badge next to it; the STORE column and the action button carry those.",
        tr: "Liste görünümü mağaza adını başlığın altında ve Unavailable rozetini başlığın yanında tekrarlamıyor; bunları STORE sütunu ve işlem düğmesi gösteriyor.",
      },
      {
        en: "Store names under a cover are separated by a quiet dot instead of a plus sign; the +N count remains for extra stores.",
        tr: "Kapak altındaki mağaza adları artık artı işareti yerine sakin bir orta nokta ile ayrılıyor; fazladan mağazalar için +N sayacı kalıyor.",
      },
    ],
  },
  {
    version: "0.1.39",
    date: "2026-10-29",
    items: [
      {
        en: "The left sidebar now keeps the width you left it at. Minimizing, restoring or switching to Full Screen Mode no longer reopens a rail you had closed.",
        tr: "Sol kenar çubuğu artık bıraktığınız genişlikte kalıyor. Pencereyi küçültmek, geri açmak veya Tam Ekran Modu'na geçmek kapattığınız çubuğu yeniden açmıyor.",
      },
      {
        en: "Minimizing the launcher no longer reloads the library or leaves a store page floating over it. Store pages resume at their last position and stay scrollable.",
        tr: "Launcher'ı küçültmek artık kütüphaneyi yeniden yüklemiyor veya üstünde bir mağaza sayfası bırakmıyor. Mağaza sayfaları son konumunda geri geliyor ve kaydırılabilir kalıyor.",
      },
      {
        en: "While hidden, the launcher lowers its renderer memory target; embedded store, Spotify, Discord and overlay browser pages pause their timers individually instead of keeping the whole app busy.",
        tr: "Launcher gizliyken renderer bellek hedefini düşürüyor; gömülü mağaza, Spotify, Discord ve overlay tarayıcı sayfaları tüm uygulamayı meşgul etmek yerine zamanlayıcılarını ayrı ayrı duraklatıyor.",
      },
      {
        en: "Achievement pages read the stores less often: GOG, Ubisoft, EA and Xbox answers are cached for the running session, and a game with no achievement set stops the forced Epic refresh.",
        tr: "Başarım sayfaları mağazaları daha seyrek okuyor: GOG, Ubisoft, EA ve Xbox cevapları çalışan oturum boyunca önbelleğe alınıyor; başarım seti olmayan bir oyun Epic'in zorunlu yenilemesini durduruyor.",
      },
      {
        en: "Steam's running badge wakes on registry changes instead of polling every three seconds, and the installed-game watcher reads the process table once per tick.",
        tr: "Steam'in çalışıyor rozeti her üç saniyede yoklamak yerine kayıt defteri değişikliklerinde uyanıyor; yüklü oyun izleyicisi süreç tablosunu her turda bir kez okuyor.",
      },
      {
        en: "A custom game whose launcher or updater exits immediately keeps its session: the folder watcher takes over instead of reporting a false stop.",
        tr: "Başlatıcısı veya güncelleyicisi hemen kapanan özel oyun oturumunu koruyor: sahte bir durma bildirmek yerine klasör izleyicisi devralıyor.",
      },
    ],
    improved: [
      {
        en: "The idle overlay shortcut no longer wakes the machine fifty times a second when the launcher is in the tray and no game is running.",
        tr: "Launcher tepsideyken ve oyun çalışmıyorken boştaki overlay kısayolu artık makineyi saniyede elli kez uyandırmıyor.",
      },
      {
        en: "Cover prefetch memory is capped, and the installed-game watch no longer scans the whole process table once per game.",
        tr: "Kapak ön yükleme belleği sınırlandı; yüklü oyun izleyicisi artık her oyun için tüm süreç tablosunu taramıyor.",
      },
    ],
    fixed: [
      {
        en: "A crash-recovery reload no longer leaves an orphaned store webview over the library.",
        tr: "Çökme kurtarma yeniden yüklemesi artık kütüphanenin üstünde sahipsiz bir mağaza webview'i bırakmıyor.",
      },
      {
        en: "A broken console pipe no longer writes a false crash.log or offers a crash report.",
        tr: "Kapanan konsol borusu artık sahte bir crash.log yazmıyor veya çökme raporu önermiyor.",
      },
    ],
  },
  {
    version: "0.1.38",
    date: "2026-10-25",
    items: [
      {
        en: "Estimated completion times now show the jump between tiers: main story, main + extra and 100% completion each carry the extra hours over the step before them instead of repeating the values as progress bars.",
        tr: "Tahmini bitiş süreleri artık kademeler arasındaki farkı gösteriyor: ana hikâye, ana + ekstra ve %100 bitirme, değerleri ilerleme çubuğu olarak tekrarlamak yerine bir önceki adıma göre eklenen saati taşıyor.",
      },
      {
        en: "The scores card is a clean source list: IGDB, OpenCritic and Metacritic each show a large score out of 100, and the OpenCritic tier stays as a small badge.",
        tr: "Puanlar kartı temiz bir kaynak listesi: IGDB, OpenCritic ve Metacritic 100 üzerinden büyük puanlar gösteriyor; OpenCritic seviyesi küçük bir rozet olarak kalıyor.",
      },
      {
        en: "The overview achievements card is a flat list titled Achievements for the next locked trophies, with each rarity reading as a number instead of a pill.",
        tr: "Genel bakıştaki başarımlar kartı, sıradaki kilitli kupalar için Başarımlar başlıklı düz bir liste; her nadirlik artık pill yerine sayı olarak okunuyor.",
      },
      {
        en: "Completing every achievement plays a one-shot platinum celebration in the card and the achievements tab: glow, expanding ring, sparkles, a monochrome particle burst and a shine sweep. The tab and card trophy turn into a filled cup.",
        tr: "Tüm başarımları tamamlamak kartta ve başarımlar sekmesinde tek seferlik bir platin kutlaması oynatıyor: ışık, genişleyen halka, ışıltılar, monokrom parçacık patlaması ve parlama süpürmesi. Sekme ve karttaki kupa dolu bir kupaya dönüşüyor.",
      },
      {
        en: "The news section is one editorial list: the source and date share a line, patch notes use a neutral badge, and rows no longer sit in their own boxes or lift on hover.",
        tr: "Haberler bölümü tek bir editoryal liste: kaynak ve tarih aynı satırı paylaşıyor, yama notları nötr bir rozet kullanıyor ve satırlar artık kendi kutularında durmuyor veya hover'da yükselmiyor.",
      },
    ],
    fixed: [
      {
        en: "The news header no longer repeats the story count next to the title.",
        tr: "Haberler başlığı artık hikâye sayısını başlığın yanında tekrarlamıyor.",
      },
      {
        en: "The patch-note badge no longer uses a hard-coded green, so it follows the active theme.",
        tr: "Yama notu rozeti artık sabit bir yeşil kullanmıyor; etkin temaya uyuyor.",
      },
      {
        en: "The scores card no longer draws progress meters that restated the number, and the achievements tab keeps its filled trophy through late data updates.",
        tr: "Puanlar kartı artık sayıyı tekrarlayan ilerleme çubukları çizmiyor; başarımlar sekmesi geç gelen verilerde de dolu kupasını koruyor.",
      },
    ],
  },
  {
    version: "0.1.37",
    date: "2026-10-24",
    items: [
      {
        en: "Collections now open a cover gallery with a 2x2 mosaic on every collection card, and the game picker loads 120 rows at a time with Show more instead of building the whole library up front.",
        tr: "Koleksiyonlar artık her kartta 2x2 kapak mozaiği olan bir galeride açılıyor; oyun seçici tüm kütüphaneyi baştan kurmak yerine 120 satır yükleyip Daha Fazla Göster ile devam ediyor.",
      },
      {
        en: "Settings > Appearance > Reduce motion and effects turns off animations, glass blur and hover lifts. Every page, button and feature stays available.",
        tr: "Ayarlar > Görünüm > Hareketi ve efektleri azalt, animasyonları, cam bulanıklığını ve hover hareketlerini kapatıyor. Tüm sayfalar, düğmeler ve özellikler kullanılabilir kalıyor.",
      },
      {
        en: "Smart collections group almost finished, playing, completed, on-hold and forgotten games automatically. The game page adds a status selector, and the library adds a random-game button.",
        tr: "Akıllı koleksiyonlar neredeyse bitmiş, oynanıyor, tamamlanmış, beklemede ve unutulmuş oyunları otomatik grupluyor. Oyun sayfasına durum seçici, kütüphaneye rastgele oyun düğmesi eklendi.",
      },
      {
        en: "Settings > Appearance > Interface scale zooms the whole interface from 80% to 150%, which keeps the same features readable on small screens, TVs and low-resolution laptops.",
        tr: "Ayarlar > Görünüm > Arayüz ölçeği tüm arayüzü %80 ile %150 arasında büyütüp küçültüyor; küçük ekranlarda, TV'lerde ve düşük çözünürlüklü dizüstülerde aynı özellikler okunabilir kalıyor.",
      },
      {
        en: "Settings > System > PC check reports WebView2, hardware, backend, legendary, disk space and local storage, and copies the report to the clipboard. Nothing is uploaded.",
        tr: "Ayarlar > Sistem > Bilgisayar kontrolü WebView2, donanım, arka uç, legendary, disk alanı ve yerel depolamayı raporluyor; rapor panoya kopyalanıyor. Hiçbir şey yüklenmiyor.",
      },
    ],
    fixed: [
      {
        en: "A launcher whose window disappears no longer sits in the background holding the app open. It closes itself, and the next launch opens normally instead of doing nothing.",
        tr: "Penceresi kaybolan launcher artık arka planda takılı kalmıyor. Kendini kapatıyor ve bir sonraki açılış hiçbir şey yapmamak yerine normal açılıyor.",
      },
      {
        en: "A collection game's tick now changes immediately instead of waiting for the list to repaint.",
        tr: "Koleksiyondaki bir oyunun işareti artık liste yeniden çizilmesini beklemeden anında değişiyor.",
      },
      {
        en: "Long sessions no longer keep every decoded cover in memory, and Steam's running-state poll pauses while the launcher is hidden.",
        tr: "Uzun oturumlar artık çözülen her kapağı bellekte tutmuyor; launcher gizliyken Steam çalışma durumu kontrolü de duruyor.",
      },
    ],
  },
  {
    version: "0.1.36",
    date: "2026-10-22",
    items: [
      {
        en: "Build your own theme: name it, pick a background colour and an accent, add your own photo as a backdrop if you want one, and switch to it with one click. Saved themes stay on this PC.",
        tr: "Kendi temanı oluştur: isim ver, arka plan ve vurgu rengini seç, istersen kendi fotoğrafını arka plan olarak ekle ve tek tıkla geç. Kaydedilen temalar bu bilgisayarda kalır.",
      },
      {
        en: "Theme names now describe the palette directly: Neon Grid, Blades, Gloss, Violet and Blurple.",
        tr: "Tema adları artık paleti doğrudan anlatıyor: Neon Izgara, Blades, Parlak Cam, Mor ve Blurple.",
      },
      {
        en: "Every backdrop is original vector artwork. A theme with a photo turns its panels into glass, so the image shows through the whole shell.",
        tr: "Tüm arka planlar özgün vektör çizimler. Fotoğraflı bir temada paneller cama dönüşüyor, böylece görsel tüm arayüzün arkasında görünüyor.",
      },
    ],
    fixed: [
      {
        en: "Settings > About now states that themes are original, unofficial palettes with no game assets and no endorsement.",
        tr: "Ayarlar > Hakkında artık temaların özgün, resmî olmayan paletler olduğunu; oyun varlığı içermediğini ve onaylanmadığını belirtiyor.",
      },
      {
        en: "A repeated early crash now moves the WebView2 profile aside and retries with software rendering instead of closing again.",
        tr: "Tekrarlanan erken çöküşte WebView2 profili kenara alınıyor ve yazılım işleme ile yeniden deneniyor; launcher tekrar kapanıp kalmıyor.",
      },
      {
        en: "Steam's Running flag is re-checked periodically and when a game page opens, so a game started from the Steam client no longer looks closed.",
        tr: "Steam'in Running bilgisi düzenli olarak ve oyun sayfası açılırken yeniden kontrol ediliyor; Steam istemcisinden başlatılan oyun artık kapalı görünmüyor.",
      },
      {
        en: "A main window that starts hidden or minimized is now shown automatically. Launching the app again reveals the existing window instead of leaving an invisible background process.",
        tr: "Gizli veya küçültülmüş başlayan ana pencere artık otomatik gösteriliyor. Uygulamayı yeniden başlatmak, görünmez bir arka plan süreci bırakmak yerine mevcut pencereyi öne getiriyor.",
      },
    ],
  },
  {
    version: "0.1.34",
    date: "2026-10-22",
    items: [
      {
        en: "In-app feedback reports: Settings > About or Ctrl+K opens a dialog that creates a diagnostic zip with logs, system information and redacted settings, then opens a prefilled GitHub issue where you can attach it.",
        tr: "Uygulama içi geri bildirim raporları: Ayarlar > Hakkında veya Ctrl+K ile açılan pencere; loglar, sistem bilgisi ve gizlilik için temizlenmiş ayarlarla bir tanılama zip'i oluşturur, ardından dosyayı ekleyebileceğin hazır bir GitHub sorun kaydı açar.",
      },
      {
        en: "If the launcher did not exit cleanly, the next start offers the feedback dialog automatically so the previous session can be reported before it is forgotten.",
        tr: "Launcher düzgün kapanmadıysa bir sonraki açılışta geri bildirim penceresi otomatik açılır; böylece önceki oturum unutulmadan raporlanabilir.",
      },
      {
        en: "The Media tab now respects the \"Also scan the store folders\" switch: when it is off, only the selected screenshot folder is listed.",
        tr: "Medya sekmesi artık \"Mağaza klasörlerini de tara\" anahtarına uyuyor: kapalıyken yalnızca seçilen ekran görüntüsü klasörü listeleniyor.",
      },
      {
        en: "Achievement notification positions now include center top and center bottom alongside the four corners.",
        tr: "Başarım bildirimi konumlarına dört köşenin yanında üst orta ve alt orta da eklendi.",
      },
    ],
    fixed: [
      {
        en: "The Spotify receiver no longer starts automatically when the Music page opens. It waits for Start on this PC or the play button, so a failing audio backend cannot close the launcher during boot.",
        tr: "Spotify alıcısı Müzik sayfası açıldığında artık otomatik başlamıyor. \"Bu bilgisayarda başlat\" veya oynat düğmesini bekliyor; böylece sorunlu bir ses arka ucu launcher'ı açılış sırasında kapatamıyor.",
      },
    ],
  },
  {
    version: "0.1.33",
    date: "2026-10-21",
    items: [
      {
        en: "Custom games: add a game without a store account, search Steam for metadata and artwork, keep the executable optional, import a folder, and launch, stop and track playtime like any other library title.",
        tr: "Özel oyunlar: mağaza hesabı olmadan oyun ekle, Steam'den metadata ve kapak bul, çalıştırılabilir dosyayı isteğe bağlı bırak, klasör içe aktar; diğer kütüphane oyunları gibi başlat, durdur ve oynama süresini takip et.",
      },
      {
        en: "Custom game pages can be edited from the drawer or context menu, with custom artwork, metadata, profile details and a proper stop action.",
        tr: "Özel oyun sayfaları çekmece veya sağ tık menüsünden düzenlenebiliyor; özel kapak, metadata, profil bilgileri ve düzgün bir durdurma işlemi var.",
      },
      {
        en: "Achievements now work for emulated and custom games: local unlock files are matched with the public Steam schema, and the same live watcher updates the game page.",
        tr: "Başarımlar artık emülatör ve özel oyunlarda çalışıyor: yerel başarım dosyaları herkese açık Steam şemasıyla eşleştiriliyor ve aynı canlı izleyici oyun sayfasını güncelliyor.",
      },
      {
        en: "Achievement notifications are fully customizable: four screen corners, 3/5/8-second duration, volume, a custom sound file (WAV, MP3, OGG, FLAC, M4A or AAC), master/overlay switches and a test button.",
        tr: "Başarım bildirimleri tamamen özelleştirilebiliyor: dört ekran köşesi, 3/5/8 saniye süre, ses düzeyi, özel ses dosyası (WAV, MP3, OGG, FLAC, M4A veya AAC), ana/overlay anahtarları ve test düğmesi.",
      },
      {
        en: "Unlocked achievements appear in a native in-game card over the game, and the same notification settings control its position, duration and sound.",
        tr: "Açılan başarımlar oyunun üzerinde yerel bir kart olarak görünüyor; aynı bildirim ayarları konumunu, süresini ve sesini kontrol ediyor.",
      },
      {
        en: "Pick the launcher icon: classic, Gloss or your own image; the same icon appears in the title bar.",
        tr: "Launcher simgesini seç: klasik, Gloss veya kendi görselin; aynı simge başlık çubuğunda da görünüyor.",
      },
      {
        en: "The library toolbar is compact: Add Game and Import Folder are icon buttons, with shorter store and sort labels and a sort icon.",
        tr: "Kütüphane araç çubuğu sıkıştırıldı: Oyun Ekle ve Klasör İçe Aktar simge düğmeleri oldu; mağaza ve sıralama etiketleri kısaldı ve sıralama simgesi eklendi.",
      },
    ],
    fixed: [
      {
        en: "A game that was already running when the launcher opened no longer minimizes the window or triggers a new-session toast.",
        tr: "Launcher açıldığında zaten çalışan bir oyun artık pencereyi küçültmüyor veya yeni oturum bildirimi göstermiyor.",
      },
      {
        en: "Fullscreen mode can no longer take the launcher down when it is triggered automatically; a failed switch falls back to the normal window.",
        tr: "Tam ekran modu otomatik tetiklendiğinde launcher'ı kapatamıyor; başarısız bir geçiş normal pencereye geri dönüyor.",
      },
      {
        en: "Custom games no longer disappear when no store account is signed in, and duplicate saves no longer stack up.",
        tr: "Mağaza hesabı açık değilken özel oyunlar kaybolmuyor ve yinelenen kayıtlar birikmiyor.",
      },
      {
        en: "Emulator achievements are found in more save folders, and values such as 1.0 are read correctly.",
        tr: "Emülatör başarımları daha fazla kayıt klasöründe bulunuyor ve 1.0 gibi ondalık değerler doğru okunuyor.",
      },
      {
        en: "Custom games launched outside the launcher are tracked, keep their playtime and start the achievement watcher.",
        tr: "Launcher dışından başlatılan özel oyunlar takip ediliyor, oynama süreleri korunuyor ve başarım izleyicisi başlıyor.",
      },
      {
        en: "The collections menu uses the normal pointer again, and the launcher icon selector no longer shows native hover tooltips.",
        tr: "Koleksiyonlar menüsü tekrar normal fare imlecini kullanıyor ve launcher simgesi seçici artık yerel hover tooltip'i göstermiyor.",
      },
    ],
  },
  {
    version: "0.1.32",
    date: "2026-10-21",
    items: [
      {
        en: "White Mode and Gloss themes, with a full light-theme pass across the library, game pages, profile, notes, collections and settings.",
        tr: "White Mode ve Gloss temaları; kütüphane, oyun sayfaları, profil, notlar, koleksiyonlar ve ayarlarda tam açık tema geçişi.",
      },
      {
        en: "Full Screen Mode replaces TV Mode: the window covers the taskbar and keeps the controller-first console layout.",
        tr: "TV Modu'nun yerini Tam Ekran Modu aldı: pencere artık görev çubuğunu kaplıyor ve konsol düzeni kontrolcüyle kullanılmaya devam ediyor.",
      },
      {
        en: "Physical cases for every library game: four new case styles, a holographic 3D box effect, per-store covers and 2x Steam artwork.",
        tr: "Kütüphanedeki her oyun için fiziksel kutular: dört yeni kutu stili, holografik 3D kutu efekti, mağaza bazlı kapaklar ve 2x Steam görselleri.",
      },
      {
        en: "The game page is rebuilt around the player: a larger hero, one scores card, a facts/system tab, the last session, news and patch notes, community links and IGDB add-ons.",
        tr: "Oyun sayfası oyuncuya göre yeniden kuruldu: daha büyük bir hero, tek puan kartı, gerçekler/sistem sekmesi, son oturum, haberler ve yama notları, topluluk bağlantıları ve IGDB ek paketleri.",
      },
      {
        en: "The Media tab is now a studio: screenshot viewer and editor, clip playback, trimming and joining without re-encoding.",
        tr: "Medya sekmesi artık bir stüdyo: ekran görüntüsü görüntüleyici ve düzenleyici, klip oynatma, yeniden kodlamadan kesme ve birleştirme.",
      },
      {
        en: "The Steam store runs the real SteamDB and Augmented Steam Chrome extensions; install, update, disable or remove them from Settings > Stores. The TRY price converter stays.",
        tr: "Steam mağazası gerçek SteamDB ve Augmented Steam Chrome eklentilerini çalıştırıyor; Ayarlar > Mağazalar'dan kur, güncelle, devre dışı bırak veya kaldır. TL fiyat çevirici korunuyor.",
      },
      {
        en: "Compatibility now manages Wine/Proton runners, umu-launcher, DXVK and VKD3D: per-game runner, prefix and layer overrides, prefix preparation with progress, diagnostics and resumable downloads.",
        tr: "Uyumluluk artık Wine/Proton çalıştırıcılarını, umu-launcher'ı, DXVK ve VKD3D'yi yönetiyor: oyun bazlı çalıştırıcı, prefix ve katman seçimi, ilerlemeli prefix hazırlığı, tanılama ve devam eden indirmeler.",
      },
      {
        en: "Steam game pages show Valve's Steam Deck rating, the ProtonDB tier and the anti-cheat status; answers are cached for a day.",
        tr: "Steam oyun sayfaları Valve'ın Steam Deck derecesini, ProtonDB seviyesini ve anti-cheat durumunu gösteriyor; yanıtlar bir gün önbellekte kalıyor.",
      },
      {
        en: "Collections and smart views can be the default library tab, and Settings > Library lets you choose any tab as the startup view.",
        tr: "Koleksiyonlar ve akıllı görünümler varsayılan kütüphane sekmesi olabiliyor; Ayarlar > Kütüphane'den açılıştaki görünümü seçebiliyorsun.",
      },
      {
        en: "The in-game overlay got a layout reset, tiled widgets, a grouped Discord voice list, a cleaner first screen and a close button; hidden widgets stop polling and Spotify only starts when needed.",
        tr: "Oyun içi overlay'e düzen sıfırlama, döşenmiş widget'lar, sunucuya göre gruplanmış Discord ses listesi, daha temiz bir ilk ekran ve kapatma düğmesi geldi; gizli widget'lar yoklamayı bırakıyor, Spotify yalnızca gerektiğinde başlıyor.",
      },
      {
        en: "Settings > Stores now lets you reorder store tabs, explains which clients the launcher downloads itself, and the compatibility target picker works again.",
        tr: "Ayarlar > Mağazalar'da mağaza sekmelerini sıralayabiliyorsun; hangi istemcileri launcher'ın kendi indirdiği açıklanıyor ve uyumluluk hedef seçicisi yeniden çalışıyor.",
      },
      {
        en: "The launcher paints faster: cached Steam metadata, warm game pages, fewer full repaints, a faster sidebar and an image cache that Settings > System can clear.",
        tr: "Launcher daha hızlı açılıyor: önbelleklenmiş Steam verisi, önceden ısıtılan oyun sayfaları, daha az tam yeniden çizim, daha hızlı kenar çubuğu ve Ayarlar > Sistem'den temizlenebilen görsel önbelleği.",
      },
    ],
    fixed: [
      {
        en: "The back-to-top button no longer overlaps pagination controls.",
        tr: "Yukarı çık düğmesi artık sayfalama kontrollerinin üstüne binmiyor.",
      },
      {
        en: "The compatibility platform picker opens and reacts to the selected target.",
        tr: "Uyumluluk platform seçicisi açılıyor ve seçilen hedefe göre yenileniyor.",
      },
      {
        en: "GOGdl is prepared automatically for linked GOG accounts instead of showing as missing.",
        tr: "GOGdl, bağlı GOG hesapları için eksik görünmek yerine otomatik hazırlanıyor.",
      },
      {
        en: "Steam store extension widgets render correctly, and installed copies update with the launcher.",
        tr: "Steam mağaza eklentisi widget'ları doğru çiziliyor ve kurulu kopyalar launcher ile güncelleniyor.",
      },
      {
        en: "Light themes keep switches, store logos, collection fields, notes and profile cards readable.",
        tr: "Açık temalarda anahtarlar, mağaza logoları, koleksiyon alanları, notlar ve profil kartları okunabilir kalıyor.",
      },
      {
        en: "Edge no longer shows its autofill popup over the settings search field.",
        tr: "Edge, ayarlar arama alanının üstünde otomatik doldurma penceresini göstermiyor.",
      },
      {
        en: "Full screen mode covers the taskbar on multi-monitor setups.",
        tr: "Tam ekran modu çoklu monitör kurulumlarında görev çubuğunu kaplıyor.",
      },
      {
        en: "Malformed VDF files and corrupt clip sizes no longer take down the parser or leave a broken clip.",
        tr: "Bozuk VDF dosyaları ve hatalı klip boyutları artık ayrıştırıcıyı düşürmüyor veya bozuk klip bırakmıyor.",
      },
    ],
  },
  {
    version: "0.1.31",
    date: "2026-10-18",
    items: [
      {
        en: "Discord asks for permission once, not on a loop: the Rich Presence worker was requesting a Social SDK scope that the RPC pipe rejects, and it retried every 30 seconds after a decline.",
        tr: "Discord artık izni bir kez istiyor, döngüye girmiyor: Rich Presence işçisi RPC hattının reddettiği bir Social SDK kapsamı istiyordu ve reddedildikten sonra 30 saniyede bir tekrar deniyordu.",
      },
      {
        en: "The store's screenshots open inside the launcher instead of a browser tab.",
        tr: "Mağazanın ekran görüntüleri tarayıcı sekmesi yerine launcher içinde açılıyor.",
      },
      {
        en: "The total playtime in Manage names the stores behind it, so hours played through another store or Game Pass are no longer invisible.",
        tr: "Yönet'teki toplam oynama süresi hangi mağazalardan geldiğini yazıyor; başka bir mağazada ya da Game Pass'te geçen saatler artık görünmez değil.",
      },
      {
        en: "Settings > Screenshots lists every folder the gallery reads, and the whole Documents folder is no longer scanned — only Rockstar's own folder inside it.",
        tr: "Ayarlar > Ekran Görüntüleri galerinin okuduğu tüm klasörleri listeliyor; Belgeler klasörünün tamamı artık taranmıyor, yalnızca içindeki Rockstar klasörü.",
      },
      {
        en: "Long screenshot file names no longer run over the next card.",
        tr: "Uzun ekran görüntüsü dosya adları artık yanındaki kartın üstüne taşmıyor.",
      },
      {
        en: "Similar games link to the right IGDB page; the numeric id used to land on an empty search.",
        tr: "Benzer oyunlar doğru IGDB sayfasına gidiyor; eskiden sayısal kimlik boş bir arama sayfasına düşüyordu.",
      },
      {
        en: "The genre chips under a description no longer light up like buttons — they are facts, not actions.",
        tr: "Açıklamanın altındaki tür etiketleri artık düğme gibi parlamıyor; onlar bilgi, aksiyon değil.",
      },
      {
        en: "A crash now writes a report to logs\\crash.log instead of leaving nothing behind, so a report from a user is actionable.",
        tr: "Çökme artık logs\\crash.log dosyasına rapor yazıyor; kullanıcıdan gelen bir bildirim böylece tahminle değil veriyle incelenebiliyor.",
      },
    ],
    fixed: [
      {
        en: "The Discord authorization prompt no longer returns every 30 seconds after you decline it.",
        tr: "Discord izin penceresi reddettikten sonra artık 30 saniyede bir geri gelmiyor.",
      },
      {
        en: "Broken IGDB links on the similar-games row.",
        tr: "Benzer oyunlar satırındaki kırık IGDB bağlantıları.",
      },
      {
        en: "Screenshots from unrelated folders under Documents no longer appear in the gallery.",
        tr: "Belgeler altındaki ilgisiz klasörlerden gelen görüntüler artık galeride görünmüyor.",
      },
      {
        en: "Overlapping screenshot titles in the gallery.",
        tr: "Galeride üst üste binen ekran görüntüsü başlıkları.",
      },
    ],
  },
  {
    version: "0.1.30",
    date: "2026-10-15",
    items: [
      {
        en: "The game page reads its metadata from IGDB: description, genres, age rating, community score, screenshots and similar games come from the shared Efxlve server, so no Twitch key is needed. Your own credentials still work if you prefer them.",
        tr: "Oyun sayfası künyesini artık IGDB'den okuyor: açıklama, türler, yaş sınırı, topluluk puanı, ekran görüntüleri ve benzer oyunlar paylaşılan Efxlve sunucusundan geliyor; Twitch anahtarı gerekmiyor. İstersen kendi anahtarını girmeye devam edebilirsin.",
      },
      {
        en: "Scores live in one card: the IGDB community score sits next to OpenCritic and Metacritic instead of in a block of its own.",
        tr: "Puanlar tek kartta: IGDB topluluk puanı artık kendi bloğunda değil, OpenCritic ve Metacritic'in yanında.",
      },
      {
        en: "The Media tab holds the store's screenshots above your own gallery and clips, and the similar-games card closes the overview.",
        tr: "Medya sekmesi mağazanın ekran görüntülerini kendi galerinin ve kliplerinin üstünde tutuyor; benzer oyunlar kartı Genel Bakış'ı kapatıyor.",
      },
      {
        en: "The System tab leads with the facts of this copy: platform, installed size, build and EOS support.",
        tr: "Sistem sekmesi bu kopyanın bilgileriyle başlıyor: platform, yüklü boyut, build ve EOS desteği.",
      },
      {
        en: "The Manage panel is sectioned and searchable: the search opens from the icon next to the close button, and all nine stores share the same section order.",
        tr: "Yönet paneli bölümlere ayrıldı ve aranabilir: arama, kapatma düğmesinin yanındaki ikondan açılıyor ve dokuz mağazanın hepsi aynı bölüm sırasını kullanıyor.",
      },
      {
        en: "Covers and screenshots are cached on disk, so a game page you opened once opens again without waiting for the network. Settings > System shows the size and clears it.",
        tr: "Kapaklar ve ekran görüntüleri diske kaydediliyor; bir kez açtığın oyun sayfası ağ beklemeden açılıyor. Ayarlar > Sistem boyutu gösteriyor ve temizleyebiliyor.",
      },
      {
        en: "Long descriptions collapse behind a Read more button.",
        tr: "Uzun açıklamalar \"Devamını oku\" düğmesinin arkasına katlanıyor.",
      },
      {
        en: "Update rows show the version (10.2.0.7 to 10.2.1.2) instead of the build's file name.",
        tr: "Güncelleme satırları yapının dosya adı yerine sürümü gösteriyor (10.2.0.7 - 10.2.1.2).",
      },
      {
        en: "Two accounts can own the same game: the launcher plays your own copy instead of offering to switch accounts.",
        tr: "İki hesap aynı oyuna sahip olabiliyor: launcher artık hesap değiştirmeyi önermek yerine kendi kopyanı oynatıyor.",
      },
    ],
    fixed: [
      {
        en: "IGDB matching: a standalone remaster is found again, DLC chapters and empty duplicate entries no longer win, and store titles with curly apostrophes match.",
        tr: "IGDB eşleştirmesi: tek başına duran bir remaster yeniden bulunuyor, DLC bölümleri ve boş kopya kayıtları artık kazanmıyor, kıvrık kesme işaretli mağaza adları eşleşiyor.",
      },
      {
        en: "The hero line shows the PC release, not the console release of a remaster.",
        tr: "Başlık satırı bir remaster'ın konsol çıkışını değil, PC çıkışını gösteriyor.",
      },
      {
        en: "Age ratings are picked for your region and the rest sit behind a counter.",
        tr: "Yaş sınırı bölgene göre seçiliyor ve gerisi bir sayaç arkasında duruyor.",
      },
      {
        en: "The developer and the publisher no longer appear twice when both names are the same company.",
        tr: "Geliştirici ve yayıncı aynı şirket olduğunda artık iki kez görünmüyor.",
      },
      {
        en: "The Manage panel's search no longer floats in the header, and the grey plates that read as disabled are gone.",
        tr: "Yönet panelindeki arama artık başlıkta yüzmüyor; devre dışı gibi görünen gri plakalar kaldırıldı.",
      },
      {
        en: "The completed downloads list keeps its own action button (Play or Update).",
        tr: "Tamamlanan indirmeler listesi kendi aksiyon düğmesini koruyor (Oyna veya Güncelle).",
      },
      {
        en: "An open settings row no longer closes itself on a repaint.",
        tr: "Açık bir ayar satırı yeniden çizimde kendi kendine kapanmıyor.",
      },
    ],
  },
  {
    version: "0.1.29",
    date: "2026-10-11",
    items: [
      {
        en: "The library lists Steam family shared games: titles other members share appear next to your own, and the game page marks them with a Family sharing badge.",
        tr: "Kütüphane artık Steam aile paylaşımındaki oyunları da listeliyor: diğer üyelerin paylaştığı oyunlar kendi oyunlarının yanında görünüyor ve oyun sayfası onları \"Aile paylaşımı\" rozetiyle işaretliyor.",
      },
      {
        en: "The sidebar mini player is a proper card now — a larger cover, a play button in the launcher's white accent, a grab dot on the progress bar — and it shows the elapsed and the total time.",
        tr: "Kenar çubuğu mini oynatıcısı artık düzgün bir kart: daha büyük kapak, launcher'ın beyaz vurgusuyla oynat düğmesi, ilerleme çubuğunda tutma noktası — ve hem geçen hem toplam süreyi gösteriyor.",
      },
      {
        en: "Settings → Appearance can hide the sidebar player entirely.",
        tr: "Ayarlar → Görünüm, kenar çubuğu oynatıcısını tamamen gizleyebiliyor.",
      },
      {
        en: "The Spotify page keeps Back and Reload in the player's own bar, next to the logo, and the launcher header only keeps the Connect pairing hint.",
        tr: "Spotify sayfası geri ve yenile düğmelerini oynatıcı çubuğunda, logonun yanında tutuyor; launcher başlığında yalnızca Connect eşleştirme ipucu kalıyor.",
      },
      {
        en: "The embedded Spotify page hides the desktop app promos, and its right rail collapses when the promo was the only thing in it — the song and artist view still uses the rail.",
        tr: "Gömülü Spotify sayfası masaüstü uygulaması promolarını gizliyor; sağ sütunda promodan başka içerik yoksa sütun toplanıyor — şarkı ve sanatçı görünümü sütunu yine kullanıyor.",
      },
      {
        en: "HowLongToBeat and Metacritic find the game you are actually looking at: the release year counts, Metacritic is read from its own page, and a name that cannot be the same game yields no score instead of another title's.",
        tr: "HowLongToBeat ve Metacritic artık gerçekten baktığın oyunu buluyor: çıkış yılı hesaba katılıyor, Metacritic kendi sayfasından okunuyor ve aynı oyun olamayacak bir ad eşleşirse başka oyunun puanı yerine puan gösterilmiyor.",
      },
    ],
    fixed: [
      {
        en: "The overlay's \"Disable for this game\" toggle stays out of the desktop/launcher context, and Settings → Appearance restores every blocked title — a block can no longer lock the overlay away.",
        tr: "Arayüzün \"Bu oyun için açma\" anahtarı masaüstü/launcher bağlamında görünmüyor; Ayarlar → Görünüm engellenen tüm oyunları geri açıyor — bir engel arayüzü artık kilitleyemiyor.",
      },
      {
        en: "The notifications dropdown opens on the first click over the storefront and Spotify pages, follows the selected surface theme, and closes when the page changes.",
        tr: "Bildirim menüsü mağaza ve Spotify sayfalarında ilk tıklamada açılıyor, seçili yüzey temasını izliyor ve sayfa değişince kapanıyor.",
      },
      {
        en: "The changelog floats as a card over the storefront and Spotify pages, centered on the window, and its buttons answer to a single press.",
        tr: "Changelog, mağaza ve Spotify sayfalarının üzerinde pencereye ortalanmış bir kart olarak duruyor ve düğmeleri tek basışta çalışıyor.",
      },
      {
        en: "The Spotify page no longer pauses a track while reporting what is playing, and the sidebar player follows whichever engine is actually making sound.",
        tr: "Spotify sayfası çalan parçayı bildirirken müziği artık duraklatmıyor; kenar çubuğu oynatıcısı sesi gerçekten çıkaran motoru izliyor.",
      },
      {
        en: "The Spotify receiver warms up while the page is open, so songs start without the cold start, and the mini player reacts within a second.",
        tr: "Spotify alıcısı sayfa açıkken ısınıyor; şarkılar soğuk başlama beklemeden başlıyor ve mini oynatıcı bir saniye içinde tepki veriyor.",
      },
      {
        en: "The HowLongToBeat card keeps its rows compact when a value is missing.",
        tr: "HowLongToBeat kartı bir değer eksikken satırlarını kompakt tutuyor.",
      },
    ],
  },
  {
    version: "0.1.28",
    date: "2026-10-10",
    items: [
      {
        en: "The in-game overlay is here: Shift+Tab opens a panel over the game with live FPS, CPU, GPU and memory readings, achievements, screenshots and notes, Spotify and Discord tabs, plus controller and keyboard navigation. It now wears the launcher's own theme as well: flat surfaces and one white accent.",
        tr: "Oyun içi arayüz geldi: Shift+Tab oyun üzerinde canlı FPS, CPU, GPU ve bellek okumaları, başarımlar, ekran görüntüleri ve notlar, Spotify ve Discord sekmeleri, ayrıca oyun kolu ve klavye gezinmesi olan bir panel açıyor. Panel artık launcher'ın kendi temasını da giyiyor: düz yüzeyler ve tek beyaz vurgu.",
      },
      {
        en: "The game-start hint is a slim card in the top-right corner of the game's monitor: an icon disc, a bold title and one line, sliding in and out instead of the old banner.",
        tr: "Oyun başlangıç ipucu, oyunun monitörünün sağ üstünde ince bir kart: ikon diski, kalın bir başlık ve tek satır. Eski banner yerine kayarak girip çıkıyor.",
      },
      {
        en: "Spotify lives in the launcher: the Music page embeds the normal web player, a built-in receiver plays through your own account, and a sidebar mini player handles play/pause, skip, volume and timeline scrubbing while you use other pages.",
        tr: "Spotify artık launcher'ın içinde: Müzik sayfası normal web oynatıcıyı gömüyor, launcher'ın kendi alıcısı kendi hesabınla çalıyor ve başka sayfalardayken kenar çubuğu mini oynatıcısı oynat/duraklat, atla, ses ve zaman çizelgesini üstleniyor.",
      },
      {
        en: "Discord Rich Presence shows what the receiver plays: album art and a live time bar, and while a game runs the track joins the second line.",
        tr: "Discord Rich Presence alıcının çaldığını gösteriyor: albüm kapağı ve canlı zaman çubuğu; bir oyun açıkken parça ikinci satıra katılıyor.",
      },
      {
        en: "Rockstar's Epic titles (GTA III/VC/SA Definitive Edition, GTA V, RDR2) can start without the Epic Games Launcher: the launcher relays the start itself when Epic's client is missing, and says plainly when Rockstar still insists on it.",
        tr: "Rockstar'ın Epic oyunları (GTA III/VC/SA Definitive Edition, GTA V, RDR2) Epic Games Launcher olmadan başlatılabiliyor: Epic istemcisi kurulu değilse launcher başlatmayı kendisi aktarıyor, Rockstar yine de onu isterse bunu açıkça söylüyor.",
      },
      {
        en: "Settings can hide the Spotify and Discord pages, and the sidebar player steps aside by itself when it is idle or the window is small.",
        tr: "Ayarlar Spotify ve Discord sayfalarını gizleyebiliyor; kenar çubuğu oynatıcısı boştayken ya da pencere küçükken kendiliğinden çekiliyor.",
      },
      {
        en: "Settings → Launchers knows the Rockstar Games Launcher too: it is detected, offers its download when missing and an Open client button when it is installed.",
        tr: "Ayarlar → Başlatıcılar artık Rockstar Games Launcher'ı da tanıyor: algılanıyor, eksikse indirme bağlantısı, kuruluysa \"İstemciyi aç\" düğmesi sunuyor.",
      },
    ],
    fixed: [
      {
        en: "The Completed list showed the installed game's folder size after an update; it now reports the size of the transfer itself.",
        tr: "Completed listesi bir güncellemeden sonra kurulu oyunun klasör boyutunu gösteriyordu; artık transferin kendi boyutunu yazıyor.",
      },
      {
        en: "A Rockstar title that cannot be relayed says what is missing instead of dropping into Rockstar's \"please try reinstalling\" error, and the Epic Games Launcher is found by its registry entry too, so installs moved out of the default folder work.",
        tr: "Aktarılamayan bir Rockstar oyunu, Rockstar'ın \"please try reinstalling\" hatasına düşmek yerine neyin eksik olduğunu söylüyor; Epic Games Launcher varsayılan klasörden taşınmış olsa da kayıt defteri kaydından bulunuyor.",
      },
      {
        en: "The Spotify session token stays fresh and the playlist library no longer breaks on a single odd entry, so metadata and artwork keep working.",
        tr: "Spotify oturum anahtarı tazeleniyor ve çalma listesi kitaplığı tek bir bozuk kayıtta bozulmuyor; meta veri ve kapaklar çalışmaya devam ediyor.",
      },
      {
        en: "The overlay's empty readings and empty FPS graph read quietly, and the one-time Windows permission notice stays in the view that needs it.",
        tr: "Arayüzün boş okumaları ve boş FPS grafiği sakin görünüyor; tek seferlik Windows izni bildirimi yalnızca gereken görünümde kalıyor.",
      },
      {
        en: "The profile banner picker no longer stretches store logos, opens wider and pages its grid; the Storage Manager keeps one stable size.",
        tr: "Profil banner seçicisi mağaza logolarını artık esnetmiyor, daha geniş açılıyor ve ızgarasını sayfalıyor; Depolama Yöneticisi sabit boyutta kalıyor.",
      },
      {
        en: "The feature list read the whole GTA family as single- and multiplayer; the Definitive trilogy is single-player, while GTA V and the Red Dead titles keep their online mode.",
        tr: "Özellik listesi tüm GTA ailesini tek ve çok oyunculu sayıyordu; Definitive üçlemesi tek oyunculu, GTA V ve Red Dead oyunları ise çevrimiçi modunu koruyor.",
      },
      {
        en: "HowLongToBeat also finds games whose store title carries a version tag: \"Grand Theft Auto V Enhanced\" and \"... Legacy\" look up the GTA V entry instead of staying empty.",
        tr: "HowLongToBeat, mağaza adı sürüm etiketi taşıyan oyunları da buluyor: \"Grand Theft Auto V Enhanced\" ve \"... Legacy\" artık boş kalmak yerine GTA V kaydına bakıyor.",
      },
    ],
  },
  {
    version: "0.1.27",
    date: "2026-10-08",
    items: [
      {
        en: "Hide-games and hide-achievements dialogs label every copy with its storefront, so a title owned on several stores is easy to tell apart.",
        tr: "Oyun ve başarım gizleme pencereleri her kopyayı mağazasıyla etiketliyor; birden fazla mağazada olan oyunlar artık rahatça ayırt ediliyor.",
      },
      {
        en: "Multi-store games combine their playtime and last-played time: the storefront filter no longer shuffles the library, and Settings → Appearance can show each store copy as its own card instead.",
        tr: "Birden fazla mağazadaki oyunların oynama süresi ve son oynanma zamanı birleştirildi: mağaza filtresi artık kütüphaneyi yerinden oynatmıyor; Ayarlar → Görünüm'den her kopya ayrı kart olarak da gösterilebiliyor.",
      },
      {
        en: "The Steam download row shows a progress bar under its live text.",
        tr: "Steam indirme satırı, canlı metnin altında bir ilerleme çubuğu gösteriyor.",
      },
    ],
    fixed: [
      {
        en: "Xbox achievements and gamerscore load for the whole library in the background: library badges and the profile update without opening each game page first.",
        tr: "Xbox başarımları ve gamerscore tüm kütüphane için arka planda yükleniyor: kütüphane rozetleri ve profil, her oyun sayfasını açmadan güncelleniyor.",
      },
      {
        en: "The Steam download row no longer flashes its percentage and size, and a finished transfer leaves the list immediately instead of sitting on Calculating.",
        tr: "Steam indirme satırı artık yüzde ve boyutu yanıp sönmüyor; biten transfer \"Hesaplanıyor\"da takılmak yerine listeden hemen ayrılıyor.",
      },
      {
        en: "Update rows no longer show the installed game size as if it were the update size; a paused Steam update shows its real download total.",
        tr: "Güncelleme satırları artık kurulu oyun boyutunu güncelleme boyutu gibi göstermiyor; duraklatılmış Steam güncellemesi gerçek indirme toplamını gösteriyor.",
      },
      {
        en: "The Storage Manager modal keeps one stable size instead of resizing with its list.",
        tr: "Depolama Yöneticisi penceresi artık listesine göre boyut değiştirmiyor; sabit kalıyor.",
      },
      {
        en: "The Show button in the hidden-achievements list lines up with the row's badge column.",
        tr: "Gizli başarımlar listesindeki Göster düğmesi satırın rozet kolonuyla hizalanıyor.",
      },
    ],
  },
  {
    version: "0.1.26",
    date: "2026-10-08",
    items: [
      {
        en: "The profile page is rebuilt as an Xbox-style hub: a cinematic banner hero with your avatar, presence and a stat bar, store scope chips, a horizontal Recently Played row and achievements as a cover grid.",
        tr: "Profil sayfası Xbox tarzı bir merkez olarak yeniden inşa edildi: avatarınız, çevrimiçi durumunuz ve istatistik çubuğuyla sinematik bir banner, mağaza kapsamı çipleri, yatay Son Oynananlar satırı ve kapak ızgarası biçiminde başarımlar.",
      },
      {
        en: "Achievements switch between the cover grid and a rich list table: every row carries playtime under the title, the trophy count above its progress bar, plus XP, last-used and the completion badge in its own column.",
        tr: "Başarımlar kapak ızgarası ile zengin liste tablosu arasında geçiş yapıyor: her satırda oyun adının altında oynama süresi, ilerleme çubuğunun üstünde kupa sayısı; ayrıca XP, son kullanım ve tamamlanma rozeti kendi kolonunda.",
      },
      {
        en: "The profile banner can be picked from any game in your library, per store or account, and Amazon Games gets its own scope chip and account rows in the profile.",
        tr: "Profil banner'ı kütüphanenizdeki herhangi bir oyundan mağaza veya hesap bazında seçilebiliyor; Amazon Games de profilde kendi kapsam çipi ve hesap satırlarıyla yer alıyor.",
      },
      {
        en: "The game overview shows a HowLongToBeat card with main story, main + extra and completionist times in a clean vertical list.",
        tr: "Oyun genel bakışında ana hikâye, ana + ekstralar ve tamamlayıcı bitirme sürelerini sade bir dikey listede gösteren bir HowLongToBeat kartı var.",
      },
      {
        en: "The Xbox storefront is painted with the launcher's dark theme — cards, filters and dropdowns included — behind a short anti-flash veil while it loads.",
        tr: "Xbox mağazası kartlar, filtreler ve açılır menüler dahil launcher'ın koyu temasıyla boyanıyor; yüklenirken kısa bir beyaz-flaş perdesiyle örtülüyor.",
      },
    ],
    fixed: [
      {
        en: "The profile and the Xbox store stop reloading what did not change: typing in the profile or banner search no longer rebuilds the whole grid on every keystroke, and the store theme no longer stacks observers or re-covers an already painted page.",
        tr: "Profil ve Xbox mağazası değişmeyen şeyi yeniden yüklemiyor: profil veya banner aramasında yazmak artık her tuşta tüm ızgarayı yeniden kurmuyor; mağaza teması da gözlemci biriktirmiyor ve boyanmış sayfanın üstüne perdeyi tekrar indirmiyor.",
      },
      {
        en: "Opening the profile without a signed-in Epic session no longer sends a profile fetch and four store-summary calls that could only fail.",
        tr: "Epic oturumu yokken profil açmak artık yalnızca başarısız olabilecek bir profil isteği ve dört mağaza özeti çağrısı göndermiyor.",
      },
      {
        en: "The achievement list reads cleaner: playtime sits under the game title, the trophy count above its progress bar, and the completion percentage only in the last column.",
        tr: "Başarım listesi sadeleşti: oynama süresi oyun adının altında, kupa sayısı ilerleme çubuğunun üstünde ve tamamlanma yüzdesi yalnızca son kolonda.",
      },
    ],
  },
  {
    version: "0.1.25",
    date: "2026-10-07",
    items: [
      {
        en: "The Ubisoft store's LOG IN works inside the store tab now: the page opened a popup the embedded view cannot show, so the click did nothing. The login continues on the overlay page and the store reloads signed in.",
        tr: "Ubisoft mağazasının LOG IN düğmesi artık mağaza sekmesinde çalışıyor: sayfa, gömülü görünümün gösteremediği bir açılır pencere açıyordu ve tıklama boşa gidiyordu. Giriş, overlay sayfasında devam ediyor ve mağaza giriş yapmış hâlde yenileniyor.",
      },
      {
        en: "The automatic cloud sync on game exit records and shows its time, so Last synced moves without pressing Sync; the manual run also clears its progress bar when it finishes.",
        tr: "Oyun çıkışındaki otomatik bulut eşitleme artık saatini kaydedip gösteriyor; Son eşitleme, Sync'e basmadan güncelleniyor. Elle eşitleme de bitince ilerleme çubuğunu temizliyor.",
      },
      {
        en: "A finished Steam transfer clears its row within seconds instead of sticking on Updating until the library is refreshed.",
        tr: "Biten Steam indirmesi satırını saniyeler içinde kaldırıyor; kütüphane yenilenene kadar Updating yazısında takılı kalmıyor.",
      },
      {
        en: "The Downloads tab follows Steam's layout: the installed-games list is gone, and a Completed section lists the last finished installs and updates from every store with a Play button — removable one by one or all at once.",
        tr: "İndirmeler sekmesi Steam düzenini izliyor: kurulu oyunlar listesi kaldırıldı; Tamamlananlar bölümü tüm mağazalardan son biten kurulum ve güncellemeleri Oyna düğmesiyle listeliyor — tek tek ya da tümü temizlenebiliyor.",
      },
      {
        en: "A lost Epic session no longer locks you out: saved accounts stay listed and can be switched back, the EGL session import is hidden when the launcher is not installed, and a failed import restores the previous session.",
        tr: "Kaybolan Epic oturumu artık kapıyı kilitlemiyor: kayıtlı hesaplar listelenip geri dönülebiliyor; Epic Games Launcher kurulu değilken oturum içe aktarma gizleniyor ve başarısız içe aktarma önceki oturumu geri yüklüyor.",
      },
      {
        en: "The storage manager reads as one ledger: hairline separators, a size column that lines up on every row, quiet icon actions and a smoother drive meter. Free space lost its misleading green.",
        tr: "Depolama Yöneticisi tek bir defter gibi okunuyor: ince ayırıcı çizgiler, her satırda hizalanan boyut kolonu, sakin ikon eylemleri ve daha akıcı sürücü ölçeği. Boş alan, yanıltıcı yeşilini kaybetti.",
      },
      {
        en: "Every library tab remembers its own sort order: All can stay on Title (A-Z) while Installed stays on Recently played.",
        tr: "Her kütüphane sekmesi kendi sıralamasını hatırlıyor: All, Başlık (A-Z)'de kalırken Installed, Son oynanan'da kalabiliyor.",
      },
    ],
    fixed: [
      {
        en: "Switching to a saved account whose session can no longer refresh says so instead of silently disconnecting again.",
        tr: "Yenilenemeyen bir kayıtlı oturuma geçerken sessizce tekrar düşmek yerine durum açıkça bildiriliyor.",
      },
      {
        en: "Completed entries the library cannot resolve are skipped instead of printing raw app ids.",
        tr: "Kütüphanenin çözemediği tamamlanan kayıtlar ham uygulama kimliği yazmak yerine atlanıyor.",
      },
      {
        en: "The library refresh button spins smoothly instead of ticking at eight frames a second.",
        tr: "Kütüphane yenileme düğmesi saniyede sekiz karelik tıkırtı yerine akıcı dönüyor.",
      },
    ],
  },
  {
    version: "0.1.24",
    date: "2026-10-07",
    items: [
      {
        en: "Epic cloud saves work end to end now: the sync passes the real save folder to Legendary, shows live progress file by file, and retries on a flaky connection instead of giving up.",
        tr: "Epic bulut kayıtları artık baştan sona çalışıyor: eşitleme gerçek kayıt klasörünü Legendary'ye iletiyor, dosya dosya canlı ilerleme gösteriyor ve bağlantı aksarsa pes etmek yerine yeniden deniyor.",
      },
      {
        en: "The Epic Games Launcher can be removed safely from Settings: your games, their .egstore manifests and Epic Online Services all stay, and the button hides itself when the launcher is not installed.",
        tr: "Epic Games Launcher Ayarlar'dan güvenle kaldırılabiliyor: oyunlarınız, .egstore manifestleri ve Epic Online Services yerinde kalıyor; launcher kurulu değilse buton kendini gizliyor.",
      },
      {
        en: "A path-MTU black hole is detected and fixed: the Manage panel warns when the network drops large packets and offers a one-click fix.",
        tr: "Path-MTU kara deliği algılanıp düzeltiliyor: ağ büyük paketleri düşürdüğünde Yönet paneli uyarıyor ve tek tıkla düzeltme sunuyor.",
      },
      {
        en: "The storage manager is redesigned with drive tabs, usage stats, search and store labels; its toolbar uses proper dropdowns and every column lines up.",
        tr: "Depolama yöneticisi sürücü sekmeleri, kullanım istatistikleri, arama ve mağaza etiketleriyle yenilendi; araç çubuğu düzgün açılır menüler kullanıyor ve tüm kolonlar hizalı.",
      },
      {
        en: "Riot's library lists only installed or played titles, records playtime from any launch path, and VALORANT gets its proper cover.",
        tr: "Riot kütüphanesi yalnızca kurulu ya da oynanmış oyunları listeliyor, oynanış süresini her başlatma yolundan kaydediyor ve VALORANT gerçek kapağına kavuşuyor.",
      },
      {
        en: "Sizes in the library, downloads and the game panel prefer the measured folder size, so installs the store under-reports — Fortnite showing a few hundred MB — now show their real size.",
        tr: "Kütüphanede, indirmelerde ve oyun panelinde gösterilen boyutlar artık ölçülen klasör boyutunu tercih ediyor; mağazanın eksik bildirdiği kurulumlar — birkaç yüz MB görünen Fortnite gibi — gerçek boyutunu gösteriyor.",
      },
      {
        en: "Hindi joins the 16 languages, and About links the website and Discord with their real marks.",
        tr: "Hintçe 16 dile katıldı; Hakkında sayfası siteyi ve Discord'u gerçek simgeleriyle bağlıyor.",
      },
    ],
    fixed: [
      {
        en: "A game started outside the launcher from a client-owned store (Steam, Xbox, EA, Ubisoft, Battle.net, Riot) shows as Running in every action and in the sidebar.",
        tr: "Steam, Xbox, EA, Ubisoft, Battle.net veya Riot istemcisinden launcher dışında başlatılan oyun artık tüm eylemlerde ve kenar çubuğunda Çalışıyor olarak görünüyor.",
      },
      {
        en: "Store components such as anti-cheat packages no longer appear as games in the Riot library.",
        tr: "Anti-cheat paketleri gibi mağaza bileşenleri artık Riot kütüphanesinde oyun olarak görünmüyor.",
      },
      {
        en: "Every Epic Games Launcher shortcut is removed — all-users Start Menu and the taskbar pin included — along with its own registry keys.",
        tr: "Epic Games Launcher'ın tüm kısayolları — tüm kullanıcılar Başlat Menüsü ve görev çubuğu sabitlemesi dâhil — kendi kayıt defteri anahtarlarıyla birlikte siliniyor.",
      },
      {
        en: "Steam cover art can be changed for uninstalled games too.",
        tr: "Steam kapak görseli kurulu olmayan oyunlar için de değiştirilebiliyor.",
      },
      {
        en: "Collection counts refresh right after adding or removing a game, and opening Settings from Downloads keeps the back navigation.",
        tr: "Koleksiyon sayıları oyun eklendikten veya çıkarıldıktan hemen sonra güncelleniyor; İndirmeler'den Ayarlar açıldığında geri gitme geçmişi korunuyor.",
      },
      {
        en: "Soft black is the default background for new installations, and the stores bar switches with a soft animation.",
        tr: "Yeni kurulumlarda varsayılan arka plan yumuşak siyah; mağazalar çubuğu yumuşak bir animasyonla geçiyor.",
      },
    ],
  },
  {
    version: "0.1.23",
    date: "2026-10-06",
    items: [
      {
        en: "The storage manager now covers every store: installed games from Epic, GOG, Amazon Games, Steam, Xbox, EA, Ubisoft, Battle.net and Riot are grouped by drive, and each folder's real size is measured instead of trusting store metadata. Move is offered for Epic and Amazon, and uninstall routes to the owning store's own flow.",
        tr: "Depolama yöneticisi artık tüm mağazaları kapsıyor: Epic, GOG, Amazon Games, Steam, Xbox, EA, Ubisoft, Battle.net ve Riot'taki yüklü oyunlar sürücülere göre gruplanıyor; mağaza verisine güvenmek yerine her klasörün gerçek boyutu ölçülüyor. Taşıma Epic ve Amazon için sunuluyor, kaldırma ise oyunun kendi mağazasının akışına yönlendiriliyor.",
      },
      {
        en: "Games started outside the launcher — from the Steam client, GOG Galaxy, Amazon, Xbox, EA, Ubisoft, Battle.net or Riot — now show as Running and land in Recently played.",
        tr: "Launcher dışından başlatılan oyunlar (Steam istemcisi, GOG Galaxy, Amazon, Xbox, EA, Ubisoft, Battle.net veya Riot) artık Çalışıyor olarak görünüyor ve Son oynananlar listesine ekleniyor.",
      },
    ],
    fixed: [
      {
        en: "The hide-achievements dialog follows the open profile tab instead of always listing Epic games.",
        tr: "Başarımları gizle penceresi artık açık olan profil sekmesini izliyor; her zaman Epic oyunlarını listelemiyor.",
      },
      {
        en: "Steam covers appear in the profile and TV profile without picking a cover by hand.",
        tr: "Steam kapakları profilde ve TV profilinde elle kapak seçmeden görünüyor.",
      },
    ],
  },
  {
    version: "0.1.22",
    date: "2026-10-05",
    items: [
      {
        en: "The stores bar is always logos-only now: every store shows its mark and only the open one keeps its full name. The setting was removed.",
        tr: "Mağazalar çubuğu artık her zaman yalnızca logolarla çalışır: her mağaza kendi simgesiyle görünür, yalnızca açık olanın adı tam yazılır. Ayar kaldırıldı.",
      },
      {
        en: "The library list spreads its columns out on wider windows, and the achievement bar now runs from the platform name to the percentage.",
        tr: "Kütüphane listesi geniş pencerelerde kolonlarını ferahlatır; başarım çubuğu artık platform adından yüzdeye kadar uzanır.",
      },
    ],
    fixed: [
      {
        en: "Disabling a store in Settings really removes it from the Stores bar now; the tabs stayed visible before.",
        tr: "Ayarlardan kapatılan mağaza artık Mağazalar çubuğundan gerçekten kalkıyor; önce sekmeler görünür kalıyordu.",
      },
      {
        en: "A VPN or DPI gateway that blocks Steam's token refresh no longer signs the account out; the session is kept and retried.",
        tr: "Steam'in token yenilemesini engelleyen bir VPN veya DPI ağ geçidi artık hesabı düşürmüyor; oturum korunup yeniden deneniyor.",
      },
      {
        en: "Amazon and Riot are properly capitalized in the library list instead of showing their raw ids.",
        tr: "Kütüphane listesinde Amazon ve Riot ham kimlikleri yerine doğru adlarıyla yazılıyor.",
      },
      {
        en: "Achievements of uninstalled games, completed sets included, are dimmed like the rest of the row.",
        tr: "Yüklü olmayan oyunların başarımları, tamamlanmış setler dahil, satırın geri kalanı gibi karartılıyor.",
      },
    ],
  },
  {
    version: "0.1.21",
    date: "2026-10-05",
    items: [
      {
        en: "Amazon Games (Prime Gaming) joins the launcher: sign in with Nile, browse your library and install, update, launch or uninstall your games.",
        tr: "Amazon Games (Prime Gaming) launcher'a katıldı: Nile ile oturum açın; kütüphanenizi gezin, oyunlarınızı kurun, güncelleyin, başlatın veya kaldırın.",
      },
      {
        en: "One Amazon card manages multiple accounts: connect several Amazon accounts and easily switch between them directly in Settings > Accounts.",
        tr: "Tek Amazon kartında çoklu hesap yönetimi: birden fazla Amazon hesabını bağlayın ve Ayarlar > Hesaplar üzerinden hesaplar arasında kolayca geçiş yapın.",
      },
      {
        en: "Amazon downloads stream speed, disk write, peak, ETA and the speed chart into the same card as Epic and GOG.",
        tr: "Amazon indirmeleri hızı, disk yazımını, zirve hızını, kalan süreyi ve hız grafiğini Epic ve GOG ile aynı kartta gösterir.",
      },
      {
        en: "The Amazon manage panel matches Epic: verify, move, desktop shortcut, save folder, local and cloud backup, launch arguments and environment variables.",
        tr: "Amazon yönetim paneli Epic ile aynı seviyede: doğrulama, taşıma, masaüstü kısayolu, kayıt klasörü, yerel ve bulut yedek, başlatma argümanları ve ortam değişkenleri.",
      },
      {
        en: "Amazon games show their real portrait covers, wide key art and their own catalog text; installs made outside Nile can be imported.",
        tr: "Amazon oyunları gerçek portre kapaklarını, geniş görselini ve kendi katalog metnini gösterir; Nile dışında yapılmış kurulumlar içe aktarılabilir.",
      },
      {
        en: "Amazon Games joins the profile hub, scheduled automatic updates and the storefront switcher, listed as Amazon Games.",
        tr: "Amazon Games profil merkezine, zamanlanmış otomatik güncellemelere ve mağaza sekmesine katıldı; artık Amazon Games adıyla listelenir.",
      },
      {
        en: "Settings > Launchers cleanly splits managed stores (Epic, GOG, Amazon Games) and delegated client stores (Steam, Xbox, EA, Ubisoft, Battle.net, Riot) with contextual guidance under each header.",
        tr: "Ayarlar > Başlatıcılar sayfası doğrudan yönetilen mağazaları (Epic, GOG, Amazon Games) ve istemcilerine devredilenleri (Steam, Xbox, EA, Ubisoft, Battle.net, Riot) net biçimde ayırır ve açıklamalarını başlıkların altına yerleştirir.",
      },
      {
        en: "The library store filter only lists stores that are connected or detected on this PC.",
        tr: "Kütüphane mağaza filtresi yalnızca bağlı veya bu bilgisayarda algılanan mağazaları listeler.",
      },
      {
        en: "TV Mode catches up: Amazon and companion-store games appear on the shelf, every storefront tab (Amazon Games included) opens in the store panel, and Amazon updates show in the downloads panel.",
        tr: "TV Modu güncellendi: Amazon ve yerleşik mağaza oyunları rafta görünür, Amazon Games dahil tüm mağaza sekmeleri mağaza panelinde açılır ve Amazon güncellemeleri indirmeler panelinde listelenir.",
      },
      {
        en: "Settings: the About, Launchers and Accounts sections now cover Amazon Games, and every account card lists what its store supports.",
        tr: "Ayarlar: Hakkında, Başlatıcılar ve Hesaplar bölümleri Amazon Games'i kapsıyor; her hesap kartı mağazasının neleri desteklediğini listeliyor.",
      },
    ],
    fixed: [
      {
        en: "The library filter bar keeps all tabs in a single row with mouse-wheel horizontal scrolling, and the collections menu stays pinned to the viewport without clipping.",
        tr: "Kütüphane filtre çubuğu yatay fare tekerleği kaydırmasıyla sekmeleri tek satırda tutar; koleksiyonlar menüsü taşma yapmadan ekrana sabitlenir.",
      },
      {
        en: "Spacing in Settings: info callouts and section headers (such as New Collection) now have clean breathing room and no longer touch list borders.",
        tr: "Ayarlar arayüz boşlukları: bilgi kutuları ve başlık butonları (Yeni Koleksiyon vb.) artık altlarındaki liste sınırlarına yapışmaz.",
      },
      {
        en: "TV Mode downloads stay inside the shell and allow installing companion-store games directly.",
        tr: "TV Modu indirmeleri arayüz içinde tutar ve yerleşik mağaza oyunlarının doğrudan kurulmasını sağlar.",
      },
      {
        en: "Settings > About features a clean, store-agnostic description, and translations across all 15 supported languages are fully synchronized and completed.",
        tr: "Ayarlar > Hakkında bölümü mağaza adlarından arındırılmış genel bir açıklamayla güncellendi; 15 dilin tamamındaki eksik çeviriler ve yer tutucular eşitlendi.",
      },
      {
        en: "The GOG account note no longer claims GOG Galaxy handles installing and removing games.",
        tr: "GOG hesap notu artık kurulum ve kaldırma işlerini GOG Galaxy'nin yaptığını söylemiyor.",
      },
      {
        en: "Amazon games no longer show Epic wording in the playtime editor, source notes or feature rows, and their save row says local instead of Epic cloud.",
        tr: "Amazon oyunları artık oynanış düzenleyicide, kaynak notlarında veya özellik satırlarında Epic ifadesi göstermez; kayıt satırı Epic bulutu yerine yerel kaydı söyler.",
      },
      {
        en: "The empty Favorites tab points back to the library instead of the store.",
        tr: "Boş Favoriler sekmesi mağaza yerine kütüphaneye yönlendirir.",
      },
      {
        en: "The Turkish controller section no longer says \"köprü\" and calls the pad a controller everywhere.",
        tr: "Türkçe kontrolcü bölümü artık \"köprü\" demiyor ve her yerde \"kontrolcü\" diyor.",
      },
      {
        en: "The Spanish profile chip no longer shows a TODO placeholder, and small wording fixes landed across locales.",
        tr: "İspanyolca profil rozeti artık TODO yer tutucusu göstermez; birkaç dilde küçük metin düzeltmeleri yapıldı.",
      },
      {
        en: "Discord Rich Presence no longer sticks to stale activity: the library count, TV Mode, accounts and connections that appear after Discord starts are all kept in sync.",
        tr: "Discord Rich Presence artık eski aktivitede takılı kalmaz; kütüphane sayısını, TV Modu'nu, hesapları ve Discord sonradan açıldığında kurulan bağlantıyı eşitler.",
      },
      {
        en: "The collections menu closes when the library scrolls or the window resizes, and the filter strip keeps its horizontal position across refreshes.",
        tr: "Koleksiyonlar menüsü kütüphane kaydırılınca veya pencere boyutlanınca kapanır; filtre şeridi yenilemelerde yatay konumunu korur.",
      },
      {
        en: "Amazon account changes (add, switch, remove, sign out) wait until a running download finishes, and a failed sign-in restores the previous account instead of leaving the card signed out.",
        tr: "Amazon hesap işlemleri (ekleme, değiştirme, kaldırma, çıkış) süren indirme bitene kadar bekler; başarısız oturum açma önceki hesabı geri yükler ve kartı bağlantısız bırakmaz.",
      },
      {
        en: "Amazon session loads no longer start the Nile CLI just to read the sign-in state, and account listings no longer recopy the whole library.",
        tr: "Amazon oturum yüklemeleri yalnızca oturum durumunu okumak için Nile CLI başlatmaz; hesap listeleme tüm kütüphaneyi yeniden kopyalamaz.",
      },
    ],
  },
  {
    version: "0.1.20",
    date: "2026-10-01",
    fixed: [
      {
        en: "Opening notifications on the store keeps the store page where it is. The list sits on top of it.",
        tr: "Mağaza sekmesinde bildirimleri açmak mağaza sayfasını kapatmaz veya kaydırmaz. Liste sayfanın üstünde durur.",
      },
      {
        en: "Restoring the launcher from the taskbar no longer flashes from a tiny window to fullscreen.",
        tr: "Launcher görev çubuğundan geri açılınca küçük bir pencereden tam ekrana zıplamaz.",
      },
      {
        en: "Settings lists the Steam client, not every installed Steam game.",
        tr: "Ayarlar her Steam oyununu değil, Steam istemcisini listeler.",
      },
      {
        en: "A Steam game that has already finished downloading is no longer shown as downloading.",
        tr: "İndirmesi bitmiş bir Steam oyunu artık indiriliyor olarak görünmez.",
      },
    ],
  },
  {
    version: "0.1.19",
    date: "2026-10-01",
    items: [
      {
        en: "Personal Cloud Save Backup: seamlessly back up and restore game saves with Google Drive (OAuth 2.0 PKCE) and WebDAV.",
        tr: "Kişisel Bulut Kayıt Yedeği: oyun save'lerinizi Google Drive (OAuth 2.0 PKCE) ve WebDAV ile tek tıkla veya otomatik yedekleyin ve geri yükleyin.",
      },
      {
        en: "Resumable Upload Engine: large save archives (e.g. 250MB+ Neon Grid saves) upload reliably with Google Drive's resumable chunked protocol.",
        tr: "Kesintisiz Yükleme Motoru: 250MB+ boyutundaki büyük save dosyaları Google Drive Resumable protokolüyle kopmadan güvenle yüklenir.",
      },
      {
        en: "Multi-Version History: inspect full backup history per game with timestamps, sizes, and separate Restore and Delete actions.",
        tr: "Çoklu Sürüm Geçmişi: her oyun için alınan tüm yedekleri zaman damgası ve boyutlarıyla listeleyin; bağımsız Geri Yükle ve Sil butonlarıyla yönetin.",
      },
      {
        en: "Bring Your Own Credentials (BYOC): fully independent Google Cloud setup with zero developer fees, zero user caps, and isolated appData sandboxing.",
        tr: "Topluluk için Bağımsız Bulut (BYOC): kurumsal onay veya kullanıcı limiti olmadan, kişisel Google Cloud anahtarlarınız ve gizli appData alanı ile %100 gizli kullanım.",
      },
      {
        en: "In-App Setup Guide & Documentation: interactive parameter guide modal and comprehensive setup documentation.",
        tr: "Uygulama İçi Kurulum Rehberi ve Dokümantasyon: adım adım yardımcı modal ve kapsamlı açık kaynak kurulum dokümantasyonu.",
      },
    ],
  },
  {
    version: "0.1.18",
    date: "2026-10-01",
    items: [
      {
        en: "Steam: sign in with your password, Steam Guard or a QR code, then browse the whole owned library — covers, playtime, achievements, add-ons, screenshots and downloads — and switch saved accounts without signing in again.",
        tr: "Steam: parola, Steam Guard veya QR koduyla giriş yapın ve sahip olduğunuz kütüphanenin tamamına bakın — kapaklar, oynama süresi, başarımlar, eklentiler, ekran görüntüleri ve indirmeler — kayıtlı hesaplar arasında yeniden giriş yapmadan geçin.",
      },
      {
        en: "TV Mode is back as a fullscreen console shell: controller navigation, an on-screen keyboard, a profile dashboard, and the app icon on the boot screen.",
        tr: "TV Modu tam ekran bir konsol kabuğu olarak geri döndü: kontrolcüyle gezinme, ekran klavyesi, profil paneli ve açılışta uygulama ikonu.",
      },
      {
        en: "Seven storefronts in one window: Epic Games, GOG, Steam, Xbox (PC games only), Battle.net, Ubisoft and EA, with each store's own logo on the Accounts page.",
        tr: "Tek pencerede yedi mağaza: Epic Games, GOG, Steam, Xbox (yalnız PC oyunları), Battle.net, Ubisoft ve EA; Hesaplar sayfasında her mağazanın kendi logosu.",
      },
      {
        en: "EA App, Ubisoft Connect and Xbox installs are detected, and launching them is handed to those clients.",
        tr: "EA App, Ubisoft Connect ve Xbox kurulumları tespit edilir; başlatma o istemcilere bırakılır.",
      },
      {
        en: "Games from every saved account show up in one library, with a one-click switch to the account that owns them.",
        tr: "Kayıtlı her hesabın oyunları tek kütüphanede görünür; oyunun sahibi olan hesaba tek tıkla geçilir.",
      },
      {
        en: "Startup is much faster on large libraries, and the controller hint bar follows the pad you actually have plugged in.",
        tr: "Büyük kütüphanelerde açılış çok daha hızlı, kontrolcü ipucu çubuğu ise takılı olan pad'e göre değişiyor.",
      },
      {
        en: "Fixes: stopping a game no longer blanks the launcher, and the light blue line along the bottom of TV Mode is gone.",
        tr: "Düzeltmeler: bir oyunu durdurmak başlatıcıyı artık boşaltmıyor ve TV Modu'nun altındaki açık mavi çizgi kalktı.",
      },
      {
        en: "More bugs added.",
        tr: "Daha fazla hata eklendi.",
      },
    ],
  },
  {
    version: "0.1.17",
    date: "2026-09-28",
    items: [
      {
        en: "GOG.COM support: connect your account under Accounts and use one library for both stores — install, verify, import, uninstall and launch DRM-free GOG games, with official store descriptions, hero art, covers and achievements.",
        tr: "GOG.COM desteği: hesabınızı Hesaplar sayfasından bağlayın ve iki mağaza için tek kütüphane kullanın — GOG oyunlarını kurun, doğrulayın, içe aktarın, kaldırın ve DRM-free başlatın; resmi mağaza açıklamaları, hero görselleri, kapaklar ve başarımlarla.",
      },
      {
        en: "GOG Galaxy integration: games installed by Galaxy are detected and imported, update checks compare installed builds, and hours played in Galaxy are imported.",
        tr: "GOG Galaxy entegrasyonu: Galaxy ile kurulmuş oyunlar tespit edilip içe aktarılır, güncelleme kontrolü kurulu sürümleri karşılaştırır ve Galaxy'de oynanan süreler içe aktarılır.",
      },
      {
        en: "Multi-account switcher for both stores, with saved sessions, per-account avatars and a sidebar account panel.",
        tr: "İki mağaza için çoklu hesap değiştirici: kayıtlı oturumlar, hesap başına avatarlar ve kenar çubuğu hesap paneli.",
      },
      {
        en: "Cloud save backup: archive saves to your own WebDAV server or Google Drive, list, restore or delete backups per game, and upload automatically when a game closes.",
        tr: "Bulut kayıt yedekleme: kayıtları kendi WebDAV sunucunuza veya Google Drive'a arşivleyin; oyun başına yedekleri listeleyin, geri yükleyin veya silin ve oyun kapanınca otomatik yükleyin.",
      },
      {
        en: "Notification center, per-game update indicators you can dismiss, and a reworked settings panel with download profiles, CDN selection, screenshot options and scheduled updates.",
        tr: "Bildirim merkezi, susturulabilen oyun bazlı güncelleme göstergeleri ve indirme profilleri, CDN seçimi, ekran görüntüsü ayarları ve zamanlanmış güncellemelerle yenilenen ayarlar paneli.",
      },
      {
        en: "Launcher self-update: new versions download silently in the background and install only when you ask; installation defers while a download or a game session is running.",
        tr: "Başlatıcı otomatik güncelleme: yeni sürümler arka planda sessizce indirilir ve yalnızca siz istediğinizde kurulur; indirme veya oyun oturumu sürerken kurulum ertelenir.",
      },
      {
        en: "Fixes: desktop shortcuts now start games through the launcher, so Epic titles no longer open and close immediately; collections can be reordered again and a failed cloud upload is reported.",
        tr: "Düzeltmeler: masaüstü kısayolları oyunları artık launcher üzerinden başlatır, Epic oyunları açılıp hemen kapanmaz; koleksiyonlar yeniden sıralanabilir ve başarısız bulut yüklemesi bildirilir.",
      },
      {
        en: "Cleanup: the TV Mode entry was removed from Settings, retired handlers, styles and translation keys were deleted, and all 15 languages are complete (1305 keys).",
        tr: "Temizlik: TV Modu girdisi Ayarlar'dan kaldırıldı, kullanılmayan işleyiciler, stiller ve çeviri anahtarları silindi; 15 dilin tamamı eksiksiz (1305 anahtar).",
      },
      {
        en: "More bugs added.",
        tr: "Daha fazla hata eklendi.",
      },
    ],
  },
  {
    version: "0.1.16",
    date: "2026-09-27",
    items: [
      {
        en: "Playtime is now counted even if you close the launcher window while a game is running: the window hides to the tray (exactly like an active download) and the session keeps going.",
        tr: "Oyun çalışırken başlatıcı penceresi kapatılsa bile oynama süresi sayılmaya devam eder: pencere sistem tepsisine gizlenir (tıpkı etkin bir indirme gibi) ve oturum sürer.",
      },
      {
        en: "If the launcher is closed by hand, restarted for an update or crashes mid-session, the measured time is recovered on the next start instead of being lost.",
        tr: "Başlatıcı elle kapatılırsa, bir güncelleme için yeniden başlatılırsa veya oturum ortasında çökerse, ölçülen süre kaybolmak yerine bir sonraki açılışta kurtarılır.",
      },
      {
        en: "The playtime explanation in Properties now says exactly that: sessions are counted here, Epic's own hours are merged in when Epic has them for that game, and not every game reports to Epic.",
        tr: "Özellikler'deki oynama süresi açıklaması güncellendi: oturumlar burada sayılır, Epic'in ilgili oyun için saati varsa birleştirilir ve her oyun Epic'e raporlama yapmaz.",
      },
    ],
  },
  {
    version: "0.1.15",
    date: "2026-09-26",
    items: [
      {
        en: "\"About the game\" now comes from the game's own store first (Epic) and falls back to Wikipedia. Source attribution line specifies \"Source: Epic Games Store\" or \"Current source: Wikipedia\" (strictly verified video game articles only).",
        tr: "\"Oyun hakkında\" bölümü artık önce oyunun kendi mağazasından (Epic) alınır ve bulunamazsa Wikipedia'ya başvurulur. Kaynak satırı \"Kaynak: Epic Games Store\" veya \"Geçerli kaynak: Wikipedia\" olarak belirtilir (yalnızca doğrulanabilir video oyunu makaleleri kabul edilir).",
      },
      {
        en: "New Search on IGDB button under the description opens the game on IGDB in your browser without needing an account or API key.",
        tr: "Açıklamanın altındaki yeni \"IGDB'de Ara\" düğmesi oyunu tarayıcınızda açar (hesap veya API anahtarı gerekmez).",
      },
      {
        en: "Real playtime: hours are read from Epic's playtime service and merged with local tracking, displaying on library covers, profile totals, and most-played sorting.",
        tr: "Gerçek oynama süresi: saatler Epic'in servisinden okunur ve yerel takiple birleştirilir; kütüphane kapaklarında, profil toplamında ve en çok oynananlar sıralamasında gösterilir.",
      },
      {
        en: "A quiet loading spinner is displayed while descriptions are fetching instead of showing \"no description\".",
        tr: "Açıklama yüklenirken \"açıklama yok\" uyarısı yerine sessiz bir yükleme göstergesi görüntülenir.",
      },
      {
        en: "Cleanups: removed deprecated overview components, styles, and 20 unused translation keys while keeping all 15 languages complete.",
        tr: "Temizlik: 15 dilin tamamı eksiksiz tutularak kullanılmayan genel bakış bileşenleri, stilleri ve 20 atıl çeviri anahtarı temizlendi.",
      },
    ],
  },
  {
    version: "0.1.14",
    date: "2026-09-26",
    items: [
      {
        en: "Library cover grows smoothly on hover and shrinks cleanly when pointer leaves without clipping contain boundaries.",
        tr: "Kütüphane kapağı imleç üzerine geldiğinde akıcı bir şekilde büyür ve imleç ayrıldığında kırpılma olmadan temiz bir şekilde küçülür.",
      },
    ],
  },
  {
    version: "0.1.13",
    date: "2026-09-26",
    items: [
      {
        en: "Fast account switching: switches accounts without full logout, displaying the saved library snapshot immediately while Epic updates in the background.",
        tr: "Hızlı hesap değiştirme: tam çıkış yapmadan hesaplar arası geçiş yapılır, Epic listesi arka planda güncellenirken kaydedilmiş kütüphane anında gösterilir.",
      },
    ],
  },
  {
    version: "0.1.12",
    date: "2026-09-26",
    items: [
      {
        en: "Optional library pagination: choose 24, 48, or 96 games per page in Settings > Appearance & Language to browse with page buttons.",
        tr: "İsteğe bağlı kütüphane sayfalama: Ayarlar > Görünüm ve Dil bölümünden sayfa başına 24, 48 veya 96 oyun seçilebilir.",
      },
      {
        en: "Optional titles under covers: display game title beneath each grid portrait.",
        tr: "Kapakların altında isteğe bağlı başlıklar: ızgaradaki her kapağın altında oyun adını gösterme seçeneği.",
      },
      {
        en: "Screenshots folder customization: configure custom directory with one-click migration and \"Open Folder\" button.",
        tr: "Ekran görüntüleri klasörü: klasör taşıma onayı ve \"Klasörü Aç\" butonu ile yakalama klasörünü özelleştirme.",
      },
      {
        en: "Image compression on by default: captures saved as AVIF (~1 MB instead of 10-15 MB) with WebP fallback.",
        tr: "Görsel sıkıştırma varsayılan olarak açık: yeni yakalamalar WebP yedeklemeli AVIF formatında (10-15 MB yerine ~1 MB) kaydedilir.",
      },
    ],
  },
  {
    version: "0.1.11",
    date: "2026-09-26",
    items: [
      {
        en: "Epic Online Services requirement detection with notification banner and direct installer download in Settings.",
        tr: "Epic Online Services gereksinimi tespiti: bildirim uyarısı ve Ayarlar'dan tek tıkla resmi yükleyici indirme.",
      },
      {
        en: "Resumable downloads: interrupted downloads or launcher exits resume seamlessly from saved files.",
        tr: "Kaldığı yerden devam eden indirmeler: kesilen indirmeler veya uygulama kapanışları kaydedilen dosyalardan devam eder.",
      },
      {
        en: "Epic Games Store search bar positioned conveniently above the embedded webview.",
        tr: "Epic Games Store arama kutusu gömülü mağaza görünümünün üzerinde açılır.",
      },
    ],
  },
  {
    version: "0.1.10",
    date: "2026-09-25",
    items: [
      {
        en: "Batch game hiding to hide multiple titles at once from the library.",
        tr: "Kütüphaneden birden fazla oyunu aynı anda gizlemek için toplu gizleme yöneticisi.",
      },
      {
        en: "Achievement row visibility controls and game title display on each row.",
        tr: "Başarım satırlarını gizleme ve her satırda oyun adını gösterme kontrolü.",
      },
      {
        en: "Library quick filter for installed games only.",
        tr: "Kütüphaneyi yalnızca yüklü oyunlara göre filtreleme seçeneği.",
      },
      {
        en: "Hidden games manager in Settings displaying covers, developers, and unhide options.",
        tr: "Ayarlar'da kapaklar, geliştirici bilgileri ve yeniden gösterme seçenekleriyle gizli oyunlar yöneticisi.",
      },
    ],
  },
  {
    version: "0.1.9",
    date: "2026-09-25",
    items: [
      {
        en: "Open-source desktop launcher for your Epic Games library powered by legendary CLI.",
        tr: "legendary CLI destekli, Epic Games kütüphaneniz için açık kaynaklı masaüstü başlatıcı.",
      },
      {
        en: "Single consolidated update action on game detail pages.",
        tr: "Oyun detay sayfalarında sadeleştirilmiş tekil güncelleme eylemi.",
      },
      {
        en: "Folder exclusion: skips third-party Rockstar, EA, and Ubisoft folders unless previously installed by Epic.",
        tr: "Klasör filtreleme: Epic tarafından önceden kurulmamışsa Rockstar, EA ve Ubisoft klasörlerini atlar.",
      },
      {
        en: "Automatic desktop shortcut cleanup upon game uninstall.",
        tr: "Oyun kaldırıldığında masaüstü kısayolunun otomatik temizlenmesi.",
      },
    ],
  },
  {
    version: "0.1.0",
    date: "2026-09-24",
    items: [
      {
        en: "Signed launcher auto-update via GitHub Releases, update manager with silent background downloads, and install gating during gameplay.",
        tr: "GitHub Releases üzerinden imzalı otomatik güncelleme sistemi, sessiz arka plan indirmesi ve oyun sırasında kurulumu erteleme.",
      },
    ],
  },
];

function pickText(item: ChangelogText): string {
  if (currentLanguage() === "tr") return item.tr;
  return item.en;
}

function renderGroup(title: string | undefined, items: ChangelogText[] | undefined): string {
  if (!items || items.length === 0) return "";
  return `
    <div class="changelog-group">
      ${title ? `<span class="changelog-group-label">${esc(title)}</span>` : ""}
      <ul class="changelog-list">
        ${items.map((item) => `<li>${esc(pickText(item))}</li>`).join("")}
      </ul>
    </div>`;
}

/**
 * The storefront and the Spotify page are native children: there the card goes
 * into the same child host the notifications dropdown uses, so the page stays
 * visible behind it. Everywhere else the plain in-page modal is used.
 */
export function openChangelogModal(): void {
  if (embeddedContentShown()) {
    void presentChangelogOverlay();
    return;
  }
  void holdStoreOverlay("changelog");
  renderChangelogModal();
}

export function closeChangelogModal(): void {
  if (changelogRoot) changelogRoot.innerHTML = "";
  if (changelogOverlayOn) {
    changelogOverlayOn = false;
    // The host is shared with the notifications dropdown.
    if (isTauri) void invoke("hide_notif_overlay").catch(() => undefined);
  }
  releaseStoreOverlay("changelog");
}

/** True while the card floats in the child host instead of the DOM. */
let changelogOverlayOn = false;

/** Sizes the host to the card and centers it over the embedded page. */
async function presentChangelogOverlay(): Promise<void> {
  if (!isTauri) {
    void holdStoreOverlay("changelog");
    renderChangelogModal();
    return;
  }

  // Measure the real card first: the host is sized to it and carries the same
  // stylesheet, so both render at the same size.
  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;left:-4000px;top:0;width:720px;visibility:hidden;";
  holder.innerHTML = changelogModalHtml();
  document.body.appendChild(holder);
  const card = holder.querySelector<HTMLElement>(".changelog-dialog");
  const width = Math.min(card?.offsetWidth ?? 640, window.innerWidth - 16);
  const height = Math.min(card?.offsetHeight ?? 640, Math.round(window.innerHeight * 0.9));
  holder.remove();

  // Centered on the launcher window, exactly where the in-page modal sits.
  const x = Math.max(8, Math.round((window.innerWidth - width) / 2));
  const y = Math.max(8, Math.round((window.innerHeight - height) / 2));
  changelogOverlayOn = true;
  try {
    await invoke("show_notif_overlay", {
      x,
      y,
      width,
      height,
      html: overlayThemeStyle() + changelogModalHtml(),
    });
  } catch {
    // No child host available: fall back to the in-page modal.
    changelogOverlayOn = false;
    void holdStoreOverlay("changelog");
    renderChangelogModal();
  }
}

/** Clicking the page behind the card closes it, like any modal. */
if (isTauri) {
  void listen<{ act?: string }>("notif-overlay-act", (event) => {
    if (event.payload?.act === "overlay-close" && changelogOverlayOn) closeChangelogModal();
  });
}

/** The card markup: one source for the DOM modal and the child host. */
function changelogModalHtml(): string {
  const currentVersion = S.appVersion || "0.1.16";

  const releasesHtml = CHANGELOG_DATA.map((rel) => {
    // "This version" belongs to the running build only. Marking the newest
    // changelog row as well made the modal claim two current versions while an
    // update was waiting in the bell.
    const isCurrent = rel.version === currentVersion;
    return `
      <div class="changelog-release">
        <div class="changelog-rel-header">
          <div class="changelog-rel-title">
            <span class="changelog-ver">v${esc(rel.version)}</span>
            ${isCurrent ? `<span class="changelog-tag current">${esc(t("changelog.current"))}</span>` : ""}
          </div>
          <span class="changelog-date">${esc(rel.date)}</span>
        </div>
        ${renderGroup(undefined, rel.items)}
        ${renderGroup(t("changelog.added"), rel.added)}
        ${renderGroup(t("changelog.improved"), rel.improved)}
        ${renderGroup(t("changelog.fixed"), rel.fixed)}
      </div>`;
  }).join("");

  return `
    <div class="modal-backdrop changelog-backdrop" data-act="changelog-backdrop">
      <div class="modal-box changelog-dialog" role="dialog" aria-modal="true" data-changelog-dialog>
        <div class="changelog-head">
          <div class="changelog-head-text">
            <h2>${esc(t("changelog.title"))}</h2>
            <span class="changelog-head-badge">v${esc(currentVersion)}</span>
          </div>
          <button type="button" class="col-modal-close" data-act="close-changelog-modal" title="${esc(t("common.close"))}">
            ${icon("x", 16)}
          </button>
        </div>
        <div class="changelog-body">
          ${releasesHtml}
        </div>
      </div>
    </div>`;
}

export function renderChangelogModal(): void {
  if (!changelogRoot) return;
  changelogRoot.innerHTML = changelogModalHtml();
}
