# Pazar notu

27 Aralık 2026'da yazıldı. Fiyatlar o gün şirketlerin kendi sayfalarından okundu, kaynaklar altta. Fiyat önerisi ve müşteri bulma planı varsayımdır, hiçbiri denenmedi. Turnike'nin müşterisi yok.

## Önce kötü haber

Bu projeye başlarken varsayımım şuydu: kendi sunucunda çalışan, açık kaynak ve onay isteyen MCP ağ geçidi az. Yanlışmış. 27 Aralık 2026'da bakınca çok sayıda örnek çıktı. Bazılarında onay kuyruğu ve değişikliği belli eden günlük de var.

| Proje                                                           | Ne                                         | Bizden farkı                                                |
| --------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------- |
| [pipelock](https://github.com/pipelab-org/pipelock)             | Go, Apache 2.0, 1.070 yıldız               | Ajanın ağ trafiğini tarar. Çok daha geniş ve olgun.         |
| [Cordum](https://github.com/cordum-io/cordum)                   | 504 yıldız, kaynağı açık ama BUSL lisanslı | Ajan işleri için büyük bir yönetim katmanı.                 |
| [airlock](https://github.com/airlock-dev/airlock)               | TypeScript, MIT, 20 yıldız                 | Aynı fikir, geliştiricinin kendi bilgisayarı için.          |
| [mkamranr/mcp-gateway](https://github.com/mkamranr/mcp-gateway) | Python, yıldızı yok                        | Özellikleri bize en yakın olan: onay, Helm, OpenID Connect. |

Demek ki "ağ geçidi yaptık" diye satılacak bir şey yok. Kalan dar yer şu.

## Dar yer: onaylayan kişi yazılımcı değilse

İncelediğim on açık kaynak projenin hiçbirinin README dosyasında Türkçe geçmiyor. Onay çoğunda komut satırından, sohbet uygulamasından ya da yazılımcıya göre yapılmış bir panelden veriliyor. Turnike'nin üzerinde durduğu şeyler:

1. **Onay sayfasını iade masasındaki takım lideri de okur.** Parametreler satır satır, neden beklediği kendi dilinde, görünmez karakterler işaretli.
2. **Ay sonunda verilecek bir tablo çıkar.** Her çağrıya bir satır: kim yaptı, kim onayladı, nasıl bitti. Türkçe başlıkla, tablo programında doğrudan açılır.
3. **Giriş ücretsiz sürümün içinde.** Rakiplerde kurumsal giriş ve denetim günlüğü çoğu zaman en pahalı pakette.
4. **Hata oranı yazılı.** Demo kurallarının ayrılmış bölümde 26 zararlı çağrıdan 7'sini geçirdiği README'de duruyor.

Bunların hiçbiri kopyalanması zor şeyler değil. Koruyan şey kod değil, Türkiye'deki küçük ekibi tanımak olur.

## Kim öder

Beş ile elli kişi arası, müşteri verisine dokunan bir ajan denemek isteyen ekipler:

- **E-ticaret ve pazar yeri satıcıları.** Destek ajanı iade yapsın istiyorlar, ama büyük iadeyi insan onaylasın.
- **Çağrı merkezi ve dış hizmet firmaları.** Müşterileri "bu değişikliği kim yaptı" diye soruyor ve sözleşmede bunun cevabı isteniyor.
- **Muhasebe ve ön muhasebe yazılımı kullanan ofisler.** Ajan fatura kessin, ama gönderilmeden önce biri baksın.
- **Bu firmalara ajan kuran yazılım evleri.** Aynı onay ekranını her müşteriye yeniden yazmak istemiyorlar. Tek satışla birden çok kuruluma ulaştığı için ilk aranacak grup bu.

Parayı veren genelde kurucu ya da operasyon müdürüdür. Kuran kişi yazılımcıdır. Onay sayfasına her gün bakan kişi ise bunların ikisi de değildir.

## Sorun, onların ağzından

Bunlar gerçek müşteri alıntısı değil. Görüşmelerde doğrulanması gereken tahminler:

- "Ajan iyi çalışıyor, ama iade yetkisi vermeye korkuyorum."
- "Bir şey olursa kimin onayladığını bulamam."
- "Onay için herkes bana mesaj atıyor, üç gün sonra hangisine evet dediğimi hatırlamıyorum."
- "Yazılımcı bir panel yaptı, ama benim ekipten kimse anlamıyor."

## Rakipler ve fiyatları

| Ürün                                               | Fiyat                                                                         | Dikkat çeken                                                           |
| -------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [TrueFoundry](https://www.truefoundry.com/pricing) | Üç kişiye kadar 0 dolar. Pro kişi başı ayda 25 dolar. Kurumsal fiyat sorulur. | Günlük ücretsizde 7, Pro'da 30 gün. Kendi sunucuna kurulum kurumsalda. |
| [Zuplo](https://zuplo.com/pricing)                 | Ücretsiz. Builder ayda 25 dolar. Kurumsal fiyat sorulur.                      | Kurumsal giriş ve denetim günlüğü yalnız kurumsalda.                   |
| [Gatana](https://www.gatana.ai/pricing)            | Beş kişiye kadar ücretsiz. Pro kurum başı ayda 125 dolar.                     | Kendi sunucuna kurulum yalnız kurumsalda.                              |
| [Bifrost](https://www.getmaxim.ai/pricing)         | Açık kaynak sürüm ücretsiz. Kurumsal fiyat sorulur.                           | Denetim günlüğü ve kurumsal giriş kurumsalda.                          |
| [Metomic](https://www.metomic.io/pricing/)         | Kişi başı, rakam yazmıyor, görüşme isteniyor.                                 | Daha çok veri sızıntısına bakar.                                       |

[Composio](https://composio.dev/pricing) da ayda 29 dolar artı çağrı başı ücretle satıyor, ama asıl işi hazır bağlantılar. Bu satır [Gatana'nın fiyat karşılaştırmasından](https://www.gatana.ai/guides/how-much-does-an-mcp-gateway-cost) alındı, yani bir rakibin yazısından.

Çıkan sonuç: 25 ile 125 dolar arası bir bant var. "Kim onayladı" sorusunun cevabı ise çoğu zaman "fiyat için bizi arayın" bölümünde duruyor. Küçük ekip tam orada açıkta kalıyor.

## Ne ücretsiz, ne ücretli

**Ücretsiz ve açık kaynak (bugün var):** ağ geçidi, kurallar, onay sayfası, giriş, günlük ve denetimi, tablo raporu, Helm paketi. Güvenlikle ilgili hiçbir şey ücretli pakete saklanmaz. Yoksa ücretsiz sürüme güvenilmez.

**Ücretli olabilecekler (hiçbiri yazılmadı):**

- Sunucuyu bizim işletmemiz, yedek ve güncelleme dahil
- Slack, Teams ve e-posta ile haber verme, telefondan onay
- Günlüğün son halini her gün bizde saklamak. Böylece kayıt silindiğini üçüncü bir taraf da gösterebilir
- Kuralları birlikte yazma ve ayda bir gözden geçirme
- Sık kullanılan Türk yazılımları için hazır bağlantılar

## Fiyat fikri (varsayım)

- Kendi sunucunda: ücretsiz
- Bizim işlettiğimiz: ekip başına ayda 1.500 TL, kişi sayısına bakmadan. Kişi başı ücret burada yanlış teşvik verir: onaylayan sayısını azaltmak kimsenin işine gelmez.
- Kurulum ve ilk kurallar: bir kez 10.000 TL

Rakamlar tahmindir. İlk beş görüşmede sorulacak soru "bunu bugün nasıl yapıyorsunuz ve ayda kaç saatinizi alıyor" olmalı. Cevap iki saatin altındaysa bu fiyat tutmaz.

## İlk on ekip nasıl bulunur

Kimseyle iletişime geçilmedi. Plan şu:

1. **Ajan kuran beş yazılım evi.** Onlar için hazır bir demo: kendi MCP sunucuları, üç kural, onay ekranı. Aranacak yer: LinkedIn'de Türkiye'den MCP ya da ajan projesi paylaşanlar.
2. **Üç e-ticaret ekibi.** Destek iadesini ajana bırakmayı düşünen, günde en az yirmi iadesi olan mağazalar. Teklif: iki hafta boyunca yalnız günlük tutmak, hiçbir şeyi engellememek. Bu izleme kipi bugün yok, ilk yazılacak şey olabilir.
3. **İki çağrı merkezi.** Kendi iş deneyimim burada işe yarar, çağrı merkezinde çalıştım.

Vazgeçme ölçüsü de baştan belli olsun: on görüşmede üç kişi "bunu yarın denerim" demezse sorun sandığım kadar acı vermiyordur. O zaman proje portföyde kalır ve ürün olarak bırakılır.

## Herkese açık bir demo?

Şimdilik yok, açılmasına ayrıca karar verilecek. Mantıklı olan, yalnız uydurma dükkânla çalışan, her saat sıfırlanan bir kopya olurdu. Önce ziyaretçilerin yazdığı metinlerin birbirine görünmemesi ve kaynak sınırı çözülmeli. Tanıtım sayfasındaki tarayıcıda çalışan küçük model bu işin çoğunu sunucu olmadan görüyor.
