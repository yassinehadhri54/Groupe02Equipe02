import 'dart:convert';

import '../../../core/network/auth_repository.dart';
import '../models/booking.dart';

String? _stringValue(Object? value) =>
    value is String && value.trim().isNotEmpty ? value.trim() : null;

enum PaymentMode {
  mock,
  sandbox,
  unknown;

  static PaymentMode fromValue(Object? value) => switch (value) {
    'mock' => PaymentMode.mock,
    'sandbox' => PaymentMode.sandbox,
    _ => PaymentMode.unknown,
  };
}

class PaymentException implements Exception {
  const PaymentException(
    this.message, {
    this.statusCode,
    this.retryable = false,
  });

  final String message;
  final int? statusCode;
  final bool retryable;

  @override
  String toString() => message;
}

class PaymentRecord {
  const PaymentRecord({
    required this.id,
    required this.mode,
    required this.status,
    this.checkoutUrl,
    this.expiresAt,
    this.reservationId,
    this.amount,
    this.currency,
    this.refundStatus,
    this.amountRefunded,
    this.createdAt,
  });

  factory PaymentRecord.fromJson(Map<String, dynamic> json) {
    final id = _stringValue(json['paymentId']) ?? _stringValue(json['id']);
    final status = _stringValue(json['status']);
    if (id == null || status == null) {
      throw const FormatException('Required payment fields are missing.');
    }

    return PaymentRecord(
      id: id,
      mode: PaymentMode.fromValue(json['mode']),
      status: status.toLowerCase(),
      checkoutUrl: sandboxCheckoutUri(json['payUrl']),
      expiresAt: Booking.parseCreatedAt(json['expiresAt']),
      reservationId: _stringValue(json['reservationId']),
      amount: _amount(json['amount']),
      currency: _stringValue(json['currency']),
      refundStatus: _stringValue(json['refundStatus']),
      amountRefunded: _amount(json['amountRefunded']),
      createdAt: Booking.parseCreatedAt(json['createdAt']),
    );
  }

  final String id;
  final PaymentMode mode;
  final String status;
  final Uri? checkoutUrl;
  final DateTime? expiresAt;
  final String? reservationId;
  final double? amount;
  final String? currency;
  final String? refundStatus;
  final double? amountRefunded;
  final DateTime? createdAt;

  static double? _amount(Object? value) {
    final amount = value is num ? value.toDouble() : null;
    return amount != null && amount.isFinite && amount >= 0 ? amount : null;
  }

  bool matchesSandboxBooking(Booking booking) =>
      mode == PaymentMode.sandbox &&
      reservationId == booking.id &&
      currency == 'TND' &&
      amount != null &&
      amount! > 0 &&
      booking.totalPrice.isFinite &&
      (amount! * 1000).round() == (booking.totalPrice * 1000).round();

  bool get checkoutExpired => expiresAt?.isAfter(DateTime.now()) == false;

  static Uri? sandboxCheckoutUri(Object? value) {
    final uri = value is String ? Uri.tryParse(value) : null;
    return uri != null &&
            uri.scheme == 'https' &&
            uri.host == 'sandbox.dhmad.tn' &&
            uri.port == 443 &&
            uri.userInfo.isEmpty
        ? uri
        : null;
  }
}

class PaymentRepository {
  const PaymentRepository({required this.authRepository});

  final AuthRepository authRepository;

  Future<PaymentMode> fetchMode() async {
    try {
      final response = await authRepository.getAuthenticated(
        '/api/payments/config',
      );
      final data = _responseData(response.body);
      return PaymentMode.fromValue(data['mode']);
    } on AuthException catch (error) {
      throw _fromAuthException(error);
    } on FormatException {
      throw const PaymentException(
        'La configuration du paiement reçue du serveur est invalide.',
      );
    }
  }

  Future<PaymentRecord> initiatePayment(String reservationId) async {
    if (reservationId.trim().isEmpty) {
      throw const PaymentException('Identifiant de réservation manquant.');
    }

    try {
      final response = await authRepository.postAuthenticated(
        '/api/payments/initiate',
        {'reservationId': reservationId},
      );
      if (response.statusCode != 200 && response.statusCode != 201) {
        throw const PaymentException(
          'Le serveur n’a pas confirmé l’initialisation du paiement.',
        );
      }
      return PaymentRecord.fromJson(_responseData(response.body));
    } on AuthException catch (error) {
      throw _fromAuthException(error);
    } on FormatException {
      throw const PaymentException(
        'La réponse d’initialisation du paiement est invalide.',
      );
    }
  }

  Future<PaymentRecord> confirmMockPayment(String paymentId) async {
    if (paymentId.trim().isEmpty) {
      throw const PaymentException('Identifiant de paiement manquant.');
    }

    try {
      final response = await authRepository.postAuthenticated(
        '/api/payments/${Uri.encodeComponent(paymentId)}/confirm-mock',
        const {},
      );
      if (response.statusCode != 200) {
        throw const PaymentException(
          'Le serveur n’a pas confirmé le paiement de démonstration.',
        );
      }
      return PaymentRecord.fromJson(_responseData(response.body));
    } on AuthException catch (error) {
      throw _fromAuthException(error);
    } on FormatException {
      throw const PaymentException(
        'La confirmation du paiement reçue du serveur est invalide.',
      );
    }
  }

  Future<PaymentRecord> fetchPayment(String paymentId) async {
    if (paymentId.trim().isEmpty) {
      throw const PaymentException('Identifiant de paiement manquant.');
    }

    try {
      final response = await authRepository.getAuthenticated(
        '/api/payments/${Uri.encodeComponent(paymentId)}',
      );
      return PaymentRecord.fromJson(_responseData(response.body));
    } on AuthException catch (error) {
      throw _fromAuthException(error);
    } on FormatException {
      throw const PaymentException(
        'Le statut du paiement reçu du serveur est invalide.',
      );
    }
  }

  Future<PaymentRecord?> findCurrentSandboxPayment(String reservationId) =>
      _findSandboxPayment(reservationId, const {
        'pending',
        'initiating',
        'paid',
        'refunded',
      });

  Future<PaymentRecord?> findSettledSandboxPayment(String reservationId) =>
      _findSandboxPayment(reservationId, const {'paid', 'refunded'});

  Future<PaymentRecord?> _findSandboxPayment(
    String reservationId,
    Set<String> statuses,
  ) async {
    try {
      final response = await authRepository.getAuthenticated(
        '/api/payments/my-payments',
      );
      final body = jsonDecode(utf8.decode(response.bodyBytes));
      if (body is! Map || body['success'] != true || body['data'] is! List) {
        throw const FormatException();
      }
      final matching = <PaymentRecord>[];
      for (final item in body['data'] as List) {
        if (item is Map<String, dynamic> &&
            item['reservationId'] == reservationId &&
            item['mode'] == 'sandbox' &&
            statuses.contains(item['status'])) {
          matching.add(PaymentRecord.fromJson(item));
        }
      }
      if (matching.isEmpty) return null;
      matching.sort((a, b) {
        final bySettlement = (_isSettled(b) ? 1 : 0).compareTo(
          _isSettled(a) ? 1 : 0,
        );
        if (bySettlement != 0) return bySettlement;
        final byDate = (b.createdAt?.millisecondsSinceEpoch ?? 0).compareTo(
          a.createdAt?.millisecondsSinceEpoch ?? 0,
        );
        return byDate == 0 ? a.id.compareTo(b.id) : byDate;
      });
      return matching.first;
    } on AuthException catch (error) {
      throw _fromAuthException(error);
    } on FormatException {
      throw const PaymentException(
        'La liste des paiements reçue est invalide.',
      );
    }
  }

  bool _isSettled(PaymentRecord payment) =>
      payment.status == 'paid' || payment.status == 'refunded';

  Future<String> verifySandboxPayment(String paymentId) =>
      _sandboxAction(paymentId, 'verify');

  Future<String> cancelSandboxPayment(String paymentId) =>
      _sandboxAction(paymentId, 'cancel');

  Future<String> _sandboxAction(String paymentId, String action) async {
    try {
      final response = await authRepository.postAuthenticated(
        '/api/payments/${Uri.encodeComponent(paymentId)}/$action',
        const {},
      );
      final data = _responseData(response.body);
      final status = _stringValue(data['status']);
      if (data['paymentId'] != paymentId || status == null) {
        throw const FormatException();
      }
      return status;
    } on AuthException catch (error) {
      throw _fromAuthException(error);
    } on FormatException {
      throw const PaymentException(
        'Le statut du paiement reçu du serveur est invalide.',
      );
    }
  }

  Map<String, dynamic> _responseData(String body) {
    final decoded = jsonDecode(body);
    if (decoded is! Map<String, dynamic> ||
        decoded['success'] != true ||
        decoded['data'] is! Map<String, dynamic>) {
      throw const FormatException('Invalid payment response.');
    }
    return decoded['data'] as Map<String, dynamic>;
  }

  PaymentException _fromAuthException(AuthException error) {
    return PaymentException(
      error.message,
      statusCode: error.statusCode,
      retryable: error.retryable,
    );
  }
}
