package com.wallet.payment.infrastructure.paymob;

import com.wallet.payment.domain.PaymentGateway;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/**
 * Local-development stand-in for Paymob, active only when app.paymob.enabled=false.
 * It returns a fake payment page URL so the API flow can be tried without real
 * credentials. The webhook endpoint and all money logic stay fully real; only the
 * hosted payment page is stubbed.
 */
@Component
@ConditionalOnProperty(name = "app.paymob.enabled", havingValue = "false", matchIfMissing = true)
class StubPaymentGateway implements PaymentGateway {

    private static final Logger log = LoggerFactory.getLogger(StubPaymentGateway.class);

    /** Where this deployment answers: the stub page is opened in a browser, so the
     *  link has to point at the public host, never at localhost. */
    private final String publicBaseUrl;

    StubPaymentGateway(@org.springframework.beans.factory.annotation.Value(
            "${app.public-base-url:http://localhost:8081}") String publicBaseUrl) {
        this.publicBaseUrl = publicBaseUrl.endsWith("/")
                ? publicBaseUrl.substring(0, publicBaseUrl.length() - 1)
                : publicBaseUrl;
    }

    @Override
    public PaymentIntent createPaymentIntent(Long topUpId, String merchantOrderId, long amountMinor,
                                             String currency, String customerEmail, String customerFullName) {
        log.info("Stub payment gateway: pretending to create Paymob payment for top-up {} ({} {})",
                topUpId, amountMinor, currency);
        long fakeOrderId = 10_000_000L + topUpId;
        String fakeUrl = publicBaseUrl + "/stub-checkout/" + merchantOrderId;
        return new PaymentIntent(fakeOrderId, fakeUrl);
    }
}
