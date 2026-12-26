package com.wallet.payment.presentation;

import com.wallet.payment.application.HandlePaymobWebhookUseCase;
import com.wallet.payment.application.PaymobTransactionCallback;
import com.wallet.payment.application.WebhookProcessingResult;
import com.wallet.payment.domain.TopUp;
import com.wallet.payment.domain.TopUpRepository;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * The page behind the stub payment link. With Paymob switched off the gateway
 * hands the user a URL, and this is what answers it: an amount, a pay button,
 * and the same use case a real Paymob callback drives. It exists only while
 * app.paymob.enabled=false, so a real deployment never exposes it.
 */
@Controller
@RequestMapping("/stub-checkout")
@ConditionalOnProperty(name = "app.paymob.enabled", havingValue = "false", matchIfMissing = true)
class StubCheckoutController {

    // The webhook handler treats a transaction id it has seen as an already
    // processed payment (existsByPaymobTransactionId), and this counter lives in
    // memory: a restart put it back at its seed, so the first stub payment after
    // a deploy reused an id, was answered ALREADY_PROCESSED, and credited
    // nothing - the trial page then said "the top-up has not arrived yet".
    // Seeding from the clock keeps the ids unique across restarts.
    private static final AtomicLong TRANSACTION_IDS = new AtomicLong(System.currentTimeMillis() * 1000L);

    private final TopUpRepository topUpRepository;
    private final HandlePaymobWebhookUseCase handlePaymobWebhookUseCase;

    StubCheckoutController(TopUpRepository topUpRepository,
                           HandlePaymobWebhookUseCase handlePaymobWebhookUseCase) {
        this.topUpRepository = topUpRepository;
        this.handlePaymobWebhookUseCase = handlePaymobWebhookUseCase;
    }

    @GetMapping(value = "/{merchantOrderId}", produces = MediaType.TEXT_HTML_VALUE)
    @ResponseBody
    String page(@PathVariable String merchantOrderId) {
        Optional<TopUp> topUp = topUpRepository.findByMerchantOrderId(merchantOrderId);
        if (topUp.isEmpty()) {
            return pageShell("الطلب غير موجود", "<p>لا يوجد طلب شحن بهذا الرقم.</p>");
        }
        TopUp order = topUp.get();
        String amount = String.format("%.2f %s", order.amountMinor() / 100.0, order.currency());
        String body = "<p>المبلغ: <strong>" + amount + "</strong></p>"
                + "<p>الطلب: " + merchantOrderId + "</p>"
                + "<p>الحالة: " + order.status() + "</p>"
                + (order.status() == com.wallet.payment.domain.TopUpStatus.PENDING
                        ? "<form method=\"post\" action=\"/stub-checkout/" + merchantOrderId + "/pay\">"
                          + "<button type=\"submit\">ادفع</button></form>"
                        : "<p>تمت معالجة هذا الطلب بالفعل.</p>");
        return pageShell("دفع تجريبي", body);
    }

    @PostMapping(value = "/{merchantOrderId}/pay", produces = MediaType.TEXT_HTML_VALUE)
    @ResponseBody
    String pay(@PathVariable String merchantOrderId) {
        Optional<TopUp> topUp = topUpRepository.findByMerchantOrderId(merchantOrderId);
        if (topUp.isEmpty()) {
            return pageShell("الطلب غير موجود", "<p>لا يوجد طلب شحن بهذا الرقم.</p>");
        }
        TopUp order = topUp.get();
        PaymobTransactionCallback callback = new PaymobTransactionCallback(
                TRANSACTION_IDS.incrementAndGet(),
                merchantOrderId,
                order.amountMinor(),
                order.currency(),
                true,
                false,
                false,
                false,
                false);
        WebhookProcessingResult result = handlePaymobWebhookUseCase.execute(callback);
        String body = "<p>تم الدفع. النتيجة: " + result + "</p>"
                + "<p>ارجع للتطبيق وشوف رصيدك.</p>";
        return pageShell("تم الدفع", body);
    }

    private static String pageShell(String title, String body) {
        return "<!doctype html><html lang=\"ar\" dir=\"rtl\"><head><meta charset=\"utf-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<title>" + title + "</title><style>"
                + "body{font-family:system-ui,sans-serif;background:#0f1720;color:#e8eef5;"
                + "display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}"
                + ".card{background:#16212e;padding:28px 32px;border-radius:16px;max-width:420px;width:90%}"
                + "button{margin-top:18px;width:100%;padding:14px;border:0;border-radius:10px;"
                + "background:#2f80ed;color:#fff;font-size:17px;cursor:pointer}"
                + "</style></head><body><div class=\"card\"><h1>" + title + "</h1>" + body
                + "</div></body></html>";
    }
}
