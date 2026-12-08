import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:myfirstflutterp/core/network/auth_repository.dart';
import 'package:myfirstflutterp/core/theme/app_theme.dart';
import 'package:myfirstflutterp/features/merchant/data/merchant_api_repository.dart';
import 'package:myfirstflutterp/features/merchant/models/merchant_order.dart';
import 'package:myfirstflutterp/features/merchant/screens/merchant_reservations_screen.dart';
import 'package:myfirstflutterp/features/merchant/screens/verify_pickup_screen.dart';

class _TokenStore implements AuthTokenStore {
  final tokens = {'campussave_id_token': 'mock-auth-token'};

  @override
  Future<String?> read(String key) async => tokens[key];

  @override
  Future<void> write(String key, String value) async {
    tokens[key] = value;
  }

  @override
  Future<void> delete(String key) async {
    tokens.remove(key);
  }
}

MerchantApiRepository _repository(
  Future<http.Response> Function(http.Request) handler, {
  _TokenStore? tokens,
}) {
  return MerchantApiRepository(
    AuthRepository(
      client: MockClient(handler),
      tokenStore: tokens ?? _TokenStore(),
    ),
  );
}

http.Response _success(Object data) => http.Response(
  jsonEncode({'success': true, 'data': data}),
  200,
  headers: {'content-type': 'application/json; charset=utf-8'},
);

http.Response _failure(int status, String message) =>
    http.Response(jsonEncode({'success': false, 'message': message}), status);

Map<String, dynamic> _order(
  String id, {
  String? payment = 'paid',
  String status = 'pending',
  int seconds = 1795280000,
}) => {
  'reservationId': id,
  'offerId': 'offer-1',
  'offerName': 'Panier $id',
  'quantity': 2,
  'totalPrice': 7.25,
  'status': status,
  'paymentStatus': payment,
  'createdAt': {'_seconds': seconds, '_nanoseconds': 0},
};

Future<void> _show(WidgetTester tester, Widget screen) async {
  await tester.pumpWidget(MaterialApp(theme: AppTheme.light, home: screen));
}

void main() {
  setUpAll(() => GoogleFonts.config.allowRuntimeFetching = false);
  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets('loads reservations and sorts dated items newest first', (
    tester,
  ) async {
    final response = Completer<http.Response>();
    final repository = _repository((request) {
      expect(request.method, 'GET');
      expect(request.url.path, '/api/reservations/merchant');
      expect(request.headers['Authorization'], 'Bearer mock-auth-token');
      return response.future;
    });
    await _show(tester, MerchantReservationsScreen(repository: repository));
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    response.complete(
      _success([
        _order('ancien', status: 'rejected', payment: 'failed'),
        _order('récent', seconds: 1795280800),
      ]),
    );
    await tester.pumpAndSettle();
    expect(
      tester.getTopLeft(find.text('Panier récent')).dy,
      lessThan(tester.getTopLeft(find.text('Panier ancien')).dy),
    );
    expect(find.text('7.250 DT'), findsNWidgets(2));
    expect(find.text('2 portions'), findsNWidgets(2));
    expect(find.text('Refusée'), findsOneWidget);
    expect(find.text('Échoué'), findsOneWidget);
    expect(find.text('Payé'), findsOneWidget);
    expect(find.byIcon(Icons.schedule_rounded), findsNWidgets(2));
  });

  testWidgets('shows a retryable network failure and then the empty state', (
    tester,
  ) async {
    var requests = 0;
    final repository = _repository((request) async {
      if (++requests == 1) {
        throw http.ClientException('Simulated network failure');
      }
      return _success([]);
    });
    await _show(tester, MerchantReservationsScreen(repository: repository));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('Impossible de contacter le serveur'),
      findsOneWidget,
    );
    await tester.tap(find.text('Réessayer'));
    await tester.pumpAndSettle();
    expect(find.text('Aucune réservation reçue.'), findsOneWidget);
    expect(requests, 2);
  });

  test('pending order actions follow backend payment rules, including legacy orders', () {
    for (final payment in [
      'paid',
      'unpaid',
      'failed',
      'processing',
      'pending',
      null,
      'unexpected',
    ]) {
      final order = MerchantOrder.fromJson(_order('test', payment: payment));
      expect(order.allows(MerchantOrderAction.confirm), payment == 'paid');
      expect(
        order.allows(MerchantOrderAction.reject),
        !['paid', 'pending', 'processing'].contains(payment),
      );
    }
    for (final status in [
      'confirmed',
      'cancelled',
      'rejected',
      'completed',
      'unexpected',
    ]) {
      final order = MerchantOrder.fromJson(_order('test', status: status));
      expect(MerchantOrderAction.values.any(order.allows), isFalse);
    }
  });

  for (final (payment, confirmEnabled, rejectVisible, explanation) in [
    ('unpaid', false, true, 'Le paiement doit être effectué'),
    ('paid', true, false, null),
    ('processing', false, false, 'Le paiement est en cours'),
    (null, false, true, 'Le paiement n’est pas indiqué comme payé'),
  ]) {
    testWidgets('pending payment $payment keeps confirmation visible', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final methods = <String>[];
      final repository = _repository((request) async {
        methods.add(request.method);
        return _success([_order('item', payment: payment)]);
      });
      await _show(tester, MerchantReservationsScreen(repository: repository));
      await tester.pumpAndSettle();
      final confirm = find.byKey(const ValueKey('merchant-confirm-item'));
      expect(confirm.hitTestable(), findsOneWidget);
      expect(
        tester.widget<FilledButton>(confirm).onPressed != null,
        confirmEnabled,
      );
      expect(
        find.byKey(const ValueKey('merchant-reject-item')),
        rejectVisible ? findsOneWidget : findsNothing,
      );
      if (explanation != null) {
        expect(find.textContaining(explanation).hitTestable(), findsOneWidget);
        await tester.tap(confirm);
        await tester.pumpAndSettle();
        expect(find.text('Confirmer la réservation ?'), findsNothing);
      } else {
        expect(
          find.byKey(const ValueKey('merchant-confirm-blocker-item')),
          findsNothing,
        );
      }
      expect(methods, ['GET']);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets(
    'an already confirmed reservation no longer offers a transition',
    (tester) async {
      final repository = _repository((request) async {
        expect(request.method, 'GET');
        return _success([_order('confirmed', status: 'confirmed')]);
      });
      await _show(tester, MerchantReservationsScreen(repository: repository));
      await tester.pumpAndSettle();
      expect(find.text('Confirmée'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('merchant-confirm-confirmed')),
        findsNothing,
      );
      expect(
        find.byKey(const ValueKey('merchant-reject-confirmed')),
        findsNothing,
      );
    },
  );

  testWidgets(
    'a backend refusal reloads the order without retrying the write',
    (tester) async {
      var reads = 0;
      var writes = 0;
      var changes = 0;
      final repository = _repository((request) async {
        if (request.method == 'GET') {
          reads++;
          return _success([
            _order('item', payment: reads == 1 ? 'paid' : 'unpaid'),
          ]);
        }
        writes++;
        expect(request.method, 'PUT');
        expect(request.url.path, '/api/reservations/item/status');
        expect(jsonDecode(request.body), {'status': 'confirmed'});
        return _failure(400, 'Reservation must be paid before confirmation.');
      });
      await _show(
        tester,
        MerchantReservationsScreen(
          repository: repository,
          onChanged: () => changes++,
        ),
      );
      await tester.pumpAndSettle();
      final button = find.byKey(const ValueKey('merchant-confirm-item'));
      await tester.tap(button);
      await tester.pumpAndSettle();
      await tester.tap(
        find.byKey(const ValueKey('merchant-confirm-status-change')),
      );
      await tester.pumpAndSettle();
      expect(
        find.text('Le paiement doit être effectué avant de confirmer.'),
        findsOneWidget,
      );
      expect(find.text('Confirmée'), findsNothing);
      expect(tester.widget<FilledButton>(button).onPressed, isNull);
      expect(
        find.byKey(const ValueKey('merchant-confirm-blocker-item')),
        findsOneWidget,
      );
      expect((reads, writes, changes), (2, 1, 0));
    },
  );

  testWidgets(
    'confirms and rejects through dialogs, blocks duplicate writes and refreshes',
    (tester) async {
      final update = Completer<http.Response>();
      var paid = _order('paid');
      var unpaid = _order('unpaid', payment: 'unpaid', seconds: 1795279999);
      final processing = _order(
        'processing',
        payment: 'processing',
        seconds: 1795279998,
      );
      final writes = <String>[];
      var reads = 0;
      var changes = 0;
      final repository = _repository((request) async {
        if (request.method == 'GET') {
          reads++;
          return _success([paid, unpaid, processing]);
        }
        expect(request.method, 'PUT');
        final status = jsonDecode(request.body)['status'];
        writes.add('${request.url.path} $status');
        if (status == 'confirmed') {
          final response = await update.future;
          paid = {...paid, 'status': 'confirmed'};
          return response;
        }
        unpaid = {...unpaid, 'status': 'rejected'};
        return _success(unpaid);
      });

      await _show(
        tester,
        MerchantReservationsScreen(
          repository: repository,
          onChanged: () => changes++,
        ),
      );
      await tester.pumpAndSettle();
      final confirm = find.byKey(const ValueKey('merchant-confirm-paid'));
      final reject = find.byKey(const ValueKey('merchant-reject-unpaid'));
      expect(confirm, findsOneWidget);
      expect(reject, findsOneWidget);
      expect(find.byKey(const ValueKey('merchant-reject-paid')), findsNothing);
      expect(
        tester
            .widget<FilledButton>(
              find.byKey(const ValueKey('merchant-confirm-unpaid')),
            )
            .onPressed,
        isNull,
      );
      expect(
        find.byKey(const ValueKey('merchant-reject-processing')),
        findsNothing,
      );

      await tester.tap(confirm);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Annuler'));
      await tester.pumpAndSettle();
      expect(writes, isEmpty);
      await tester.tap(confirm);
      await tester.pumpAndSettle();
      final approve = find.byKey(
        const ValueKey('merchant-confirm-status-change'),
      );
      final activate = tester.widget<FilledButton>(approve).onPressed!;
      activate();
      activate();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(writes, ['/api/reservations/paid/status confirmed']);
      expect(tester.widget<OutlinedButton>(reject).onPressed, isNull);
      expect(tester.widget<FilledButton>(confirm).onPressed, isNull);
      expect(reads, 1);
      update.complete(
        _success({'reservationId': 'paid', 'status': 'confirmed'}),
      );
      await tester.pumpAndSettle();
      expect(find.text('Confirmée'), findsOneWidget);
      expect(confirm, findsNothing);
      expect(reads, 2);

      await tester.tap(reject);
      await tester.pumpAndSettle();
      expect(find.text('Refuser la réservation ?'), findsOneWidget);
      await tester.tap(approve);
      await tester.pumpAndSettle();
      expect(writes.last, '/api/reservations/unpaid/status rejected');
      expect(writes, hasLength(2));
      expect(changes, 2);
      expect(reads, 3);
      expect(find.text('Refusée'), findsOneWidget);
    },
  );

  for (final (code, action, message, expected) in [
    (
      400,
      MerchantOrderAction.confirm,
      'Reservation must be paid before confirmation.',
      'Le paiement doit être effectué',
    ),
    (
      400,
      MerchantOrderAction.reject,
      'Cannot reject a reservation while payment is in progress or paid.',
      'Impossible de refuser',
    ),
    (401, MerchantOrderAction.confirm, 'Expired.', 'session a expiré'),
    (
      403,
      MerchantOrderAction.reject,
      'You are not allowed to update this reservation.',
      'pas autorisée',
    ),
    (404, MerchantOrderAction.confirm, 'Reservation not found.', 'introuvable'),
    (409, MerchantOrderAction.reject, 'Conflict.', 'Actualise la liste'),
  ]) {
    test('transition $action surfaces HTTP $code', () async {
      final tokens = _TokenStore();
      final repository = _repository(
        (_) async => _failure(code, message),
        tokens: tokens,
      );
      await expectLater(
        repository.updateReservationStatus('test', action),
        throwsA(
          isA<AuthException>()
              .having((error) => error.statusCode, 'status', code)
              .having((error) => error.message, 'message', contains(expected)),
        ),
      );
      expect(tokens.tokens.isEmpty, code == 401);
    });
  }

  testWidgets(
    'QR requires explicit confirmation, blocks doubles and clears the token on success',
    (tester) async {
      final token = 'Ab' * 32;
      final response = Completer<http.Response>();
      var requests = 0;
      var previews = 0;
      var changes = 0;
      final repository = _repository((request) {
        expect(request.method, 'POST');
        expect(jsonDecode(request.body), {'token': token});
        if (request.url.path == '/api/reservations/check-qr') {
          previews++;
          return Future.value(
            _success({
              'reservationId': 'pickup-1',
              'offerName': 'Panier de test',
              'quantity': 2,
              'paymentStatus': 'paid',
              'pickupStatus': 'awaiting_pickup',
            }),
          );
        }
        requests++;
        expect(request.url.path, '/api/reservations/verify-qr');
        return response.future;
      });
      await _show(
        tester,
        VerifyPickupScreen(repository: repository, onChanged: () => changes++),
      );
      final field = find.byKey(const ValueKey('merchant-pickup-token'));
      final verify = find.widgetWithText(FilledButton, 'Vérifier le code');
      await tester.enterText(field, 'incorrect');
      await tester.tap(verify);
      await tester.pumpAndSettle();
      expect(find.textContaining('Saisis un code QR valide'), findsOneWidget);
      expect(requests, 0);

      await tester.enterText(field, ' $token ');
      await tester.tap(verify);
      await tester.pumpAndSettle();
      expect(requests, 0);
      expect(previews, 1);
      expect(find.textContaining('Panier de test'), findsOneWidget);
      await tester.tap(find.text('Annuler'));
      await tester.pumpAndSettle();
      expect(requests, 0);

      await tester.tap(verify);
      await tester.pumpAndSettle();
      final accept = find.byKey(const ValueKey('merchant-confirm-pickup'));
      final activate = tester.widget<FilledButton>(accept).onPressed!;
      activate();
      activate();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(requests, 1);
      expect(previews, 2);
      expect(tester.widget<FilledButton>(verify).onPressed, isNull);
      response.complete(
        _success({
          'reservationId': 'pickup-1',
          'status': 'completed',
          'paymentStatus': 'paid',
        }),
      );
      await tester.pumpAndSettle();
      expect(changes, 1);
      expect(find.text('Retrait validé'), findsOneWidget);
      expect(find.textContaining('pickup-1'), findsOneWidget);
      expect(tester.widget<TextFormField>(field).controller!.text, isEmpty);
    },
  );

  testWidgets(
    'camera scan previews once and only confirmation validates pickup',
    (tester) async {
      final paths = <String>[];
      final repository = _repository((request) async {
        paths.add(request.url.path);
        expect(request.method, 'POST');
        expect(jsonDecode(request.body), {'token': 'a' * 64});
        if (request.url.path == '/api/reservations/check-qr') {
          return _success({
            'reservationId': 'camera-test',
            'offerName': 'Panier test caméra',
            'quantity': 2,
            'totalPrice': 10,
            'status': 'confirmed',
            'paymentStatus': 'paid',
            'pickupStatus': 'awaiting_pickup',
          });
        }
        expect(request.url.path, '/api/reservations/verify-qr');
        return _success({
          'reservationId': 'camera-test',
          'status': 'completed',
          'paymentStatus': 'paid',
        });
      });
      var scannerEnabled = true;
      await _show(
        tester,
        VerifyPickupScreen(
          repository: repository,
          scannerBuilder: (_, enabled, onCode) {
            scannerEnabled = enabled;
            return TextButton(
              onPressed: enabled
                  ? () {
                      onCode('a' * 64);
                      onCode('a' * 64);
                    }
                  : null,
              child: const Text('Détection simulée'),
            );
          },
        ),
      );
      await tester.tap(find.text('Détection simulée'));
      await tester.pumpAndSettle();
      expect(scannerEnabled, isFalse);
      expect(paths, ['/api/reservations/check-qr']);
      expect(
        find.textContaining('Panier test caméra'),
        findsOneWidget,
        reason: tester
            .widgetList<Text>(find.byType(Text))
            .map((text) => text.data)
            .whereType<String>()
            .join(' | '),
      );
      expect(find.textContaining('10.000 DT'), findsOneWidget);
      expect(find.textContaining('Réservation confirmée'), findsOneWidget);
      expect(paths, ['/api/reservations/check-qr']);
      expect(
        tester
            .widget<TextFormField>(
              find.byKey(const ValueKey('merchant-pickup-token')),
            )
            .controller!
            .text,
        isEmpty,
      );
      await tester.tap(find.text('Confirmer le retrait'));
      await tester.pumpAndSettle();
      expect(paths, [
        '/api/reservations/check-qr',
        '/api/reservations/verify-qr',
      ]);
      expect(find.text('Retrait validé'), findsOneWidget);
      await tester.tap(find.text('Scanner une autre réservation'));
      await tester.pumpAndSettle();
      expect(scannerEnabled, isTrue);
      expect(find.text('Retrait validé'), findsNothing);
    },
  );

  testWidgets(
    'invalid scan stays local and an already used code cannot be confirmed',
    (tester) async {
      final paths = <String>[];
      late ValueChanged<String> detect;
      final repository = _repository((request) async {
        paths.add(request.url.path);
        return _failure(400, 'QR Code has already been used.');
      });
      await _show(
        tester,
        VerifyPickupScreen(
          repository: repository,
          scannerBuilder: (_, _, onCode) {
            detect = onCode;
            return const SizedBox.shrink();
          },
        ),
      );
      detect('https://example.test/');
      await tester.pumpAndSettle();
      expect(paths, isEmpty);
      expect(find.textContaining('QR Code invalide'), findsOneWidget);
      await tester.tap(find.text('Scanner de nouveau'));
      await tester.pumpAndSettle();
      detect('b' * 64);
      await tester.pumpAndSettle();
      expect(paths, ['/api/reservations/check-qr']);
      expect(find.text('Ce code QR a déjà été utilisé.'), findsOneWidget);
      expect(find.text('Confirmer le retrait'), findsNothing);
    },
  );

  for (final (status, message, settings) in [
    (0, 'L’accès à la caméra a été refusé', false),
    (4, 'La caméra est bloquée', true),
  ]) {
    testWidgets('camera permission $status leaves manual entry available', (
      tester,
    ) async {
      const permissions = MethodChannel(
        'flutter.baseflow.com/permissions/methods',
      );
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(permissions, (call) async {
        expect(call.method, 'requestPermissions');
        final groups = call.arguments as List;
        return {groups.single: status};
      });
      addTearDown(() => messenger.setMockMethodCallHandler(permissions, null));
      await _show(
        tester,
        VerifyPickupScreen(
          repository: _repository((_) async {
            throw StateError(
              'Permission handling must not make an API request.',
            );
          }),
        ),
      );
      await tester.tap(find.text('Activer la caméra'));
      await tester.pumpAndSettle();
      expect(find.textContaining(message), findsOneWidget);
      expect(
        find.text('Ouvrir les réglages'),
        settings ? findsOneWidget : findsNothing,
      );
      expect(
        tester
            .widget<TextFormField>(
              find.byKey(const ValueKey('merchant-pickup-token')),
            )
            .enabled,
        isTrue,
      );
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Vérifier le code'),
            )
            .onPressed,
        isNotNull,
      );
    });
  }

  for (final (code, message, expected) in [
    (400, 'Invalid QR Code.', 'Ce code QR est invalide.'),
    (400, 'Invalid or expired QR Code.', 'Ce code QR est invalide ou expiré.'),
    (400, 'QR Code has already been used.', 'Ce code QR a déjà été utilisé.'),
    (400, 'Reservation is not paid.', 'La réservation doit être payée.'),
    (
      403,
      'You are not allowed to verify this reservation.',
      'Ce retrait n’est pas autorisé pour ton commerce.',
    ),
    (
      400,
      'Only confirmed reservations can be completed.',
      'La réservation doit être confirmée avant le retrait.',
    ),
  ]) {
    testWidgets('QR displays $message without marking the pickup as done', (
      tester,
    ) async {
      final repository = _repository((_) async => _failure(code, message));
      await _show(tester, VerifyPickupScreen(repository: repository));
      await tester.enterText(
        find.byKey(const ValueKey('merchant-pickup-token')),
        'a' * 64,
      );
      await tester.tap(find.text('Vérifier le code'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('merchant-confirm-pickup')),
        findsNothing,
      );
      expect(find.text(expected), findsOneWidget);
      expect(find.text('Retrait validé'), findsNothing);
    });
  }
}
