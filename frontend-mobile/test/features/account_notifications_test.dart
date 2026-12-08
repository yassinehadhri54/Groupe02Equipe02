import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:myfirstflutterp/core/network/auth_repository.dart';
import 'package:myfirstflutterp/features/auth/screens/login_screen.dart';
import 'package:myfirstflutterp/features/auth/screens/password_screen.dart';
import 'package:myfirstflutterp/features/notifications/data/notification_repository.dart';
import 'package:myfirstflutterp/features/notifications/screens/notifications_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _TokenStore implements AuthTokenStore {
  final values = <String, String>{};
  @override
  Future<String?> read(String key) async => values[key];
  @override
  Future<void> write(String key, String value) async {
    values[key] = value;
  }

  @override
  Future<void> delete(String key) async {
    values.remove(key);
  }
}

http.Response _json(Map<String, Object?> value, [int status = 200]) =>
    http.Response(
      jsonEncode(value),
      status,
      headers: {'content-type': 'application/json'},
    );

const _resetAction = 'Envoyer le lien de réinitialisation';
const _resetReply = {
  'success': true,
  'message':
      'If an account exists for this address, a reset link has been sent.',
};

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets('password reset validates email and shows the neutral response', (
    tester,
  ) async {
    var requests = 0;
    final repository = AuthRepository(
      client: MockClient((request) async {
        requests++;
        expect(request.url.path, '/api/auth/forgot-password');
        expect(jsonDecode(request.body), {'email': 'qa@example.test'});
        return _json(_resetReply);
      }),
    );
    await tester.pumpWidget(
      MaterialApp(home: PasswordScreen.forgot(repository: repository)),
    );
    await tester.tap(find.text(_resetAction));
    await tester.pumpAndSettle();
    expect(requests, 0);
    await tester.enterText(find.byType(TextFormField), 'qa@example.test');
    await tester.tap(find.text(_resetAction));
    await tester.pumpAndSettle();
    expect(requests, 1);
    expect(find.textContaining('Si un compte correspond'), findsOneWidget);
  });

  testWidgets(
    'login opens the reset screen, prefills email and allows going back',
    (tester) async {
      final repository = AuthRepository(
        client: MockClient((_) async {
          fail('Navigation and validation must not send an HTTP request.');
        }),
      );
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData.dark(),
          home: LoginScreen(authRepository: repository),
        ),
      );
      await tester.enterText(
        find.byKey(const ValueKey('login-email')),
        ' qa@example.test ',
      );
      final forgot = find.text('Mot de passe oublié ?');
      await tester.ensureVisible(forgot);
      await tester.tap(forgot);
      await tester.pumpAndSettle();
      final email = find.byKey(const ValueKey('reset-email'));
      expect(
        tester.widget<TextFormField>(email).controller!.text,
        'qa@example.test',
      );
      await tester.enterText(email, '');
      await tester.tap(find.text(_resetAction));
      await tester.pumpAndSettle();
      expect(find.text('Indique ton adresse e-mail.'), findsOneWidget);
      await tester.enterText(email, 'qa@');
      await tester.tap(find.text(_resetAction));
      await tester.pumpAndSettle();
      expect(find.text('Saisis une adresse e-mail valide.'), findsOneWidget);
      await tester.tap(find.text('Retour à la connexion'));
      await tester.pumpAndSettle();
      expect(find.byType(LoginScreen), findsOneWidget);
    },
  );

  testWidgets(
    'one public JSON request handles a response slower than 15 seconds',
    (tester) async {
      final requests = <http.Request>[];
      final reply = Completer<http.Response>();
      final tokens = _TokenStore();
      tokens.values['campussave_id_token'] = 'simulated-existing-session';
      final repository = AuthRepository(
        tokenStore: tokens,
        client: MockClient((request) async {
          requests.add(request);
          return reply.future;
        }),
      );
      await tester.pumpWidget(
        MaterialApp(home: PasswordScreen.forgot(repository: repository)),
      );
      await tester.enterText(
        find.byKey(const ValueKey('reset-email')),
        ' qa@example.test ',
      );
      final button = find.widgetWithText(FilledButton, _resetAction);
      final submit = tester.widget<FilledButton>(button).onPressed!;
      submit();
      submit();
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pump(const Duration(seconds: 16));
      expect(find.byType(LinearProgressIndicator), findsOneWidget);
      expect(tester.widget<FilledButton>(button).onPressed, isNull);
      reply.complete(_json(_resetReply));
      await tester.pumpAndSettle();
      final request = requests.single;
      expect(request.method, 'POST');
      expect(
        request.url.toString(),
        'http://10.0.2.2:5000/api/auth/forgot-password',
      );
      expect(request.headers['content-type'], 'application/json');
      expect(request.headers['authorization'], isNull);
      expect(jsonDecode(request.body), {'email': 'qa@example.test'});
      expect(find.textContaining('Si un compte correspond'), findsOneWidget);
      expect(find.byType(LinearProgressIndicator), findsNothing);
      expect(
        tokens.values['campussave_id_token'],
        'simulated-existing-session',
      );
    },
  );

  for (final (kind, expected) in [
    ('network', 'Impossible de contacter le serveur.'),
    (
      'server',
      'Le service de réinitialisation est momentanément indisponible.',
    ),
    ('limit', 'Trop de tentatives.'),
    ('unexpected', 'Impossible de demander la réinitialisation.'),
  ]) {
    testWidgets(
      'password reset handles $kind without exposing server details',
      (tester) async {
        final repository = AuthRepository(
          client: MockClient((_) async {
            if (kind == 'network') {
              throw http.ClientException('Internal transport details');
            }
            return _json(
              {'success': false, 'message': 'Internal test details'},
              switch (kind) {
                'server' => 503,
                'limit' => 429,
                _ => 409,
              },
            );
          }),
        );
        await tester.pumpWidget(
          MaterialApp(home: PasswordScreen.forgot(repository: repository)),
        );
        await tester.enterText(
          find.byKey(const ValueKey('reset-email')),
          'qa@example.test',
        );
        await tester.tap(find.text(_resetAction));
        await tester.pumpAndSettle();
        expect(find.textContaining(expected), findsOneWidget);
        expect(find.textContaining('Internal'), findsNothing);
        expect(find.textContaining('Si un compte correspond'), findsNothing);
        expect(
          tester
              .widget<FilledButton>(
                find.widgetWithText(FilledButton, _resetAction),
              )
              .onPressed,
          isNotNull,
        );
      },
    );
  }

  testWidgets(
    'a password reset timeout gives guidance and never retries automatically',
    (tester) async {
      final reply = Completer<http.Response>();
      var requests = 0;
      final repository = AuthRepository(
        client: MockClient((_) {
          requests++;
          return reply.future;
        }),
      );
      await tester.pumpWidget(
        MaterialApp(home: PasswordScreen.forgot(repository: repository)),
      );
      await tester.enterText(
        find.byKey(const ValueKey('reset-email')),
        'qa@example.test',
      );
      await tester.tap(find.text(_resetAction));
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pump(const Duration(seconds: 23));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Vérifie tes e-mails avant de réessayer'),
        findsOneWidget,
      );
      expect(requests, 1);
      reply.complete(_json(_resetReply));
      await tester.pumpAndSettle();
      expect(find.textContaining('Si un compte correspond'), findsNothing);
    },
  );

  test(
    'changing the password preserves the user and replaces secure tokens',
    () async {
      final tokens = _TokenStore();
      final repository = AuthRepository(
        tokenStore: tokens,
        client: MockClient((request) async {
          expect(request.url.path, '/api/auth/change-password');
          expect(request.headers['Authorization'], 'Bearer old-id');
          expect(jsonDecode(request.body), {
            'currentPassword': 'old-test-password',
            'newPassword': 'new-test-password',
          });
          return _json({
            'success': true,
            'tokens': {'idToken': 'new-id', 'refreshToken': 'new-refresh'},
          });
        }),
      );
      await repository.saveSession(
        AuthSession(
          user: AuthUser.fromJson({
            'uid': 'qa',
            'email': 'qa@example.test',
            'fullName': 'Étudiant de test',
            'role': 'student',
            'status': 'active',
          }),
          idToken: 'old-id',
          refreshToken: 'old-refresh',
        ),
      );
      await repository.changePassword('old-test-password', 'new-test-password');
      final session = (await repository.loadSession())!;
      expect(session.user.uid, 'qa');
      expect(session.idToken, 'new-id');
      expect(session.refreshToken, 'new-refresh');
    },
  );

  testWidgets(
    'notifications show the unread count and mark all via per-item routes',
    (tester) async {
      final paths = <String>[];
      final tokens = _TokenStore();
      tokens.values['campussave_id_token'] = 'test-id';
      final auth = AuthRepository(
        tokenStore: tokens,
        client: MockClient((request) async {
          paths.add('${request.method} ${request.url.path}');
          expect(request.headers['Authorization'], 'Bearer test-id');
          if (request.method == 'GET') {
            return _json({
              'success': true,
              'data': [
                {
                  'id': 'notice-1',
                  'title': 'Réservation confirmée',
                  'read': false,
                },
                {'id': 'notice-2', 'title': 'Paiement confirmé', 'read': true},
              ],
            });
          }
          return _json({
            'success': true,
            'data': {'read': true},
          });
        }),
      );
      await tester.pumpWidget(
        MaterialApp(
          home: NotificationsScreen(repository: NotificationRepository(auth)),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Notifications (1)'), findsOneWidget);
      await tester.tap(find.byTooltip('Tout marquer comme lu'));
      await tester.pumpAndSettle();
      expect(find.text('Notifications (1)'), findsNothing);
      expect(paths, [
        'GET /api/notifications',
        'PUT /api/notifications/notice-1/read',
      ]);
    },
  );
}
