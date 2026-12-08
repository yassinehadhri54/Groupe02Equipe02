import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

class AuthException implements Exception {
  const AuthException(this.message, {this.statusCode, this.retryable = false});

  final String message;
  final int? statusCode;
  final bool retryable;

  @override
  String toString() => message;
}

class AuthUser {
  const AuthUser({
    required this.uid,
    required this.email,
    required this.fullName,
    required this.role,
    required this.status,
  });

  factory AuthUser.fromJson(Map<String, dynamic> json) {
    return AuthUser(
      uid: json['uid'] as String,
      email: json['email'] as String,
      fullName: json['fullName'] as String,
      role: json['role'] as String,
      status: json['status'] as String,
    );
  }

  final String uid;
  final String email;
  final String fullName;
  final String role;
  final String status;
}

class AuthSession {
  const AuthSession({
    required this.user,
    required this.idToken,
    required this.refreshToken,
  });

  final AuthUser user;
  final String idToken;
  final String refreshToken;
}

abstract interface class AuthTokenStore {
  Future<void> write(String key, String value);
  Future<String?> read(String key);
  Future<void> delete(String key);
}

class SecureAuthTokenStore implements AuthTokenStore {
  SecureAuthTokenStore({FlutterSecureStorage? storage})
    : _storage = storage ?? const FlutterSecureStorage();

  final FlutterSecureStorage _storage;

  @override
  Future<void> write(String key, String value) =>
      _storage.write(key: key, value: value);

  @override
  Future<String?> read(String key) => _storage.read(key: key);

  @override
  Future<void> delete(String key) => _storage.delete(key: key);
}

class AuthRepository {
  AuthRepository({
    http.Client? client,
    AuthTokenStore? tokenStore,
    this._baseUrl = const String.fromEnvironment(
      'API_BASE_URL',
      defaultValue: 'http://10.0.2.2:5000',
    ),
  }) : _client = client ?? http.Client(),
       _tokenStore = tokenStore ?? SecureAuthTokenStore();

  final http.Client _client;
  final String _baseUrl;
  final AuthTokenStore _tokenStore;

  static const _legacySessionKey = 'campussave_auth_session';
  static const _userKey = 'campussave_auth_user';
  static const _idTokenKey = 'campussave_id_token';
  static const _refreshTokenKey = 'campussave_refresh_token';

  Future<void> saveSession(AuthSession session) async {
    final prefs = await SharedPreferences.getInstance();
    await _tokenStore.write(_idTokenKey, session.idToken);
    await _tokenStore.write(_refreshTokenKey, session.refreshToken);
    await prefs.setString(
      _userKey,
      jsonEncode({
        'uid': session.user.uid,
        'email': session.user.email,
        'fullName': session.user.fullName,
        'role': session.user.role,
        'status': session.user.status,
      }),
    );
    await prefs.remove(_legacySessionKey);
  }

  Future<AuthSession?> loadSession() async {
    final prefs = await SharedPreferences.getInstance();
    final idToken = await _tokenStore.read(_idTokenKey);
    final refreshToken = await _tokenStore.read(_refreshTokenKey);
    final rawUser = prefs.getString(_userKey);

    if (idToken != null && refreshToken != null && rawUser != null) {
      final user = AuthUser.fromJson(
        jsonDecode(rawUser) as Map<String, dynamic>,
      );
      return AuthSession(
        user: user,
        idToken: idToken,
        refreshToken: refreshToken,
      );
    }

    final legacy = prefs.getString(_legacySessionKey);
    if (legacy == null) return null;

    try {
      final data = jsonDecode(legacy) as Map<String, dynamic>;
      final session = AuthSession(
        user: AuthUser.fromJson(data['user'] as Map<String, dynamic>),
        idToken: data['idToken'] as String,
        refreshToken: data['refreshToken'] as String,
      );
      await saveSession(session);
      return session;
    } catch (_) {
      await prefs.remove(_legacySessionKey);
      return null;
    }
  }

  Future<void> clearSession() async {
    final prefs = await SharedPreferences.getInstance();
    await _tokenStore.delete(_idTokenKey);
    await _tokenStore.delete(_refreshTokenKey);
    await prefs.remove(_userKey);
    await prefs.remove(_legacySessionKey);
  }

  Future<AuthSession> restoreValidatedSession() async {
    final session = await loadSession();
    if (session == null) {
      throw const AuthException('Aucune session enregistrée.');
    }

    final response = await _get('/api/auth/me', session.idToken);
    final data = jsonDecode(response.body) as Map<String, dynamic>;
    final user = AuthUser.fromJson(data['user'] as Map<String, dynamic>);
    final validated = AuthSession(
      user: user,
      idToken: session.idToken,
      refreshToken: session.refreshToken,
    );
    await saveSession(validated);
    return validated;
  }

  Future<http.Response> _get(String path, String idToken) async {
    try {
      final response = await _client
          .get(
            Uri.parse('$_baseUrl$path'),
            headers: {'Authorization': 'Bearer $idToken'},
          )
          .timeout(const Duration(seconds: 15));

      if (response.statusCode >= 200 && response.statusCode < 300) {
        return response;
      }

      if (response.statusCode == 401 || response.statusCode == 403) {
        await clearSession();
        throw const AuthException('Votre session a expiré. Reconnectez-vous.');
      }

      throw const AuthException('Impossible de vérifier votre session.');
    } on AuthException {
      rethrow;
    } catch (_) {
      throw const AuthException(
        'Impossible de vérifier la session. Vérifiez la connexion au serveur.',
      );
    }
  }

  Future<http.Response> getAuthenticated(String path) {
    return _authenticatedRequest(
      (idToken) => _client
          .get(
            Uri.parse('$_baseUrl$path'),
            headers: {'Authorization': 'Bearer $idToken'},
          )
          .timeout(const Duration(seconds: 15)),
    );
  }

  Future<http.Response> getPublic(
    String path, {
    Map<String, String>? queryParameters,
  }) async {
    final uri = Uri.parse('$_baseUrl$path');
    final requestUri = queryParameters == null
        ? uri
        : uri.replace(queryParameters: queryParameters);

    try {
      final response = await _client
          .get(requestUri)
          .timeout(const Duration(seconds: 15));

      if (response.statusCode >= 200 && response.statusCode < 300) {
        return response;
      }

      if (response.statusCode >= 500) {
        throw AuthException(
          'Le serveur rencontre un problème. Réessaie plus tard.',
          statusCode: response.statusCode,
          retryable: true,
        );
      }

      throw AuthException(
        _messageFromResponse(response) ??
            'La requête a échoué (${response.statusCode}).',
        statusCode: response.statusCode,
      );
    } on AuthException {
      rethrow;
    } on FormatException {
      throw const AuthException('Réponse invalide du serveur.');
    } catch (_) {
      throw const AuthException(
        'Impossible de contacter le serveur. Vérifie ta connexion puis réessaie.',
        retryable: true,
      );
    }
  }

  Future<http.Response> postAuthenticated(
    String path,
    Map<String, dynamic> body,
  ) {
    return _authenticatedRequest(
      (idToken) => _client
          .post(
            Uri.parse('$_baseUrl$path'),
            headers: {
              'Authorization': 'Bearer $idToken',
              'Content-Type': 'application/json',
            },
            body: jsonEncode(body),
          )
          .timeout(const Duration(seconds: 15)),
    );
  }

  Future<http.Response> putAuthenticated(
    String path,
    Map<String, dynamic> body,
  ) {
    return _authenticatedRequest(
      (idToken) => _client
          .put(
            Uri.parse('$_baseUrl$path'),
            headers: {
              'Authorization': 'Bearer $idToken',
              'Content-Type': 'application/json',
            },
            body: jsonEncode(body),
          )
          .timeout(const Duration(seconds: 15)),
    );
  }

  Future<http.Response> _authenticatedRequest(
    Future<http.Response> Function(String idToken) send,
  ) async {
    final idToken = await _tokenStore.read(_idTokenKey);
    if (idToken == null || idToken.isEmpty) {
      throw const AuthException(
        'Aucune session active. Reconnecte-toi.',
        statusCode: 401,
      );
    }

    try {
      final response = await send(idToken);
      if (response.statusCode >= 200 && response.statusCode < 300) {
        return response;
      }

      if (response.statusCode == 401) {
        await clearSession();
        throw const AuthException(
          'Ta session a expiré. Reconnecte-toi.',
          statusCode: 401,
        );
      }

      if (response.statusCode == 403) {
        throw const AuthException(
          'Tu n’es pas autorisé à effectuer cette action.',
          statusCode: 403,
        );
      }

      if (response.statusCode >= 500) {
        throw AuthException(
          'Le serveur rencontre un problème. Réessaie plus tard.',
          statusCode: response.statusCode,
          retryable: true,
        );
      }

      throw AuthException(
        _messageFromResponse(response) ??
            'La requête a échoué (${response.statusCode}).',
        statusCode: response.statusCode,
      );
    } on AuthException {
      rethrow;
    } on FormatException {
      throw const AuthException('Réponse invalide du serveur.');
    } catch (_) {
      throw const AuthException(
        'Impossible de contacter le serveur. Vérifie ta connexion puis réessaie.',
        retryable: true,
      );
    }
  }

  String? _messageFromResponse(http.Response response) {
    if (response.body.isEmpty) return null;

    try {
      final data = jsonDecode(response.body);
      if (data is Map<String, dynamic>) {
        final message = data['message'];
        if (message is String && message.trim().isNotEmpty) {
          return message;
        }
      }
    } on FormatException {
      return null;
    }

    return null;
  }

  Future<AuthSession> login({required String email, required String password}) {
    return _post('/api/auth/login', {'email': email, 'password': password}, (
      data,
    ) {
      final tokens = data['tokens'] as Map<String, dynamic>;
      return AuthSession(
        user: AuthUser.fromJson(data['user'] as Map<String, dynamic>),
        idToken: tokens['idToken'] as String,
        refreshToken: tokens['refreshToken'] as String,
      );
    });
  }

  Future<void> forgotPassword(String email) async {
    try {
      await _post<void>(
        '/api/auth/forgot-password',
        {'email': email.trim()},
        (data) {
          if (data['success'] != true) {
            throw const FormatException(
              'Réponse de réinitialisation invalide.',
            );
          }
        },
        timeout: const Duration(seconds: 22),
        timeoutMessage: 'Le serveur n’a pas répondu à temps. Vérifie tes e-mails avant de réessayer.',
      );
    } on AuthException catch (error) {
      final status = error.statusCode;
      if (status == null || status == 429) rethrow;
      throw AuthException(
        switch (status) {
          400 => 'Saisis une adresse e-mail valide.',
          503 => 'Le service de réinitialisation est momentanément indisponible. Réessaie plus tard.',
          >= 500 => 'Le serveur rencontre un problème. Réessaie plus tard.',
          >= 200 && < 300 => error.message,
          _ =>
            'Impossible de demander la réinitialisation. Réessaie plus tard.',
        },
        statusCode: status,
        retryable: status >= 500,
      );
    }
  }

  Future<void> changePassword(
    String currentPassword,
    String newPassword,
  ) async {
    final session = await loadSession();
    if (session == null) {
      throw const AuthException(
        'Reconnecte-toi pour modifier ton mot de passe.',
      );
    }
    final response = await postAuthenticated('/api/auth/change-password', {
      'currentPassword': currentPassword,
      'newPassword': newPassword,
    });
    try {
      final body = jsonDecode(utf8.decode(response.bodyBytes));
      final tokens = body is Map && body['success'] == true
          ? body['tokens']
          : null;
      final idToken = tokens is Map ? tokens['idToken'] : null;
      final refreshToken = tokens is Map ? tokens['refreshToken'] : null;
      if (idToken is! String ||
          idToken.isEmpty ||
          refreshToken is! String ||
          refreshToken.isEmpty) {
        throw const FormatException();
      }
      await saveSession(
        AuthSession(
          user: session.user,
          idToken: idToken,
          refreshToken: refreshToken,
        ),
      );
    } on FormatException {
      throw const AuthException(
        'Le serveur n’a pas renvoyé une session valide. Reconnecte-toi.',
      );
    }
  }

  Future<AuthUser> register({
    required String fullName,
    required String email,
    required String password,
    String role = 'student',
  }) {
    return _post(
      '/api/auth/register',
      {
        'fullName': fullName,
        'email': email,
        'password': password,
        'role': role,
      },
      (data) => AuthUser.fromJson(data['user'] as Map<String, dynamic>),
      diagnoseRegistration: true,
    );
  }

  Future<T> _post<T>(
    String path,
    Map<String, dynamic> body,
    T Function(Map<String, dynamic>) decode, {
    bool diagnoseRegistration = false,
    Duration timeout = const Duration(seconds: 15),
    String? timeoutMessage,
  }) async {
    final uri = Uri.tryParse('$_baseUrl$path');
    if (uri == null ||
        (uri.scheme != 'http' && uri.scheme != 'https') ||
        uri.host.isEmpty) {
      throw const AuthException('L’adresse API de CampusSave est invalide.');
    }
    final stopwatch = Stopwatch()..start();
    int? statusCode;

    void logDiagnostic({required String outcome, String? exceptionType}) {
      if (!diagnoseRegistration || !kDebugMode) return;

      final exception = exceptionType == null
          ? ''
          : ' exceptionType=$exceptionType';
      debugPrint(
        '[AuthRepository.register] outcome=$outcome '
        'durationMs=${stopwatch.elapsedMilliseconds} '
        'httpStatus=${statusCode ?? 'none'}$exception '
        'endpoint=${uri.scheme}://${uri.host}:${uri.port}$path',
      );
    }

    try {
      final response = await _client
          .post(
            uri,
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode(body),
          )
          .timeout(timeout);

      statusCode = response.statusCode;
      if (response.statusCode >= 200 && response.statusCode < 300) {
        final data = jsonDecode(utf8.decode(response.bodyBytes));
        if (data is! Map<String, dynamic>) {
          throw const FormatException('Objet JSON attendu.');
        }
        final result = decode(data);
        logDiagnostic(outcome: 'response');
        return result;
      }

      throw AuthException(
        _errorMessage(response.statusCode, _messageFromResponse(response)),
        statusCode: response.statusCode,
      );
    } on AuthException catch (error) {
      logDiagnostic(
        outcome: 'http_error',
        exceptionType: error.runtimeType.toString(),
      );
      rethrow;
    } on TimeoutException catch (error) {
      logDiagnostic(
        outcome: 'timeout',
        exceptionType: error.runtimeType.toString(),
      );
      throw AuthException(
        timeoutMessage ??
            (diagnoseRegistration
                ? 'Le serveur n’a pas répondu à temps. Vérifie si ton compte existe avant de réessayer.'
                : 'Le serveur n’a pas répondu à temps. Réessaie dans un instant.'),
      );
    } catch (error) {
      if (error is FormatException ||
          error is TypeError ||
          statusCode != null) {
        logDiagnostic(
          outcome: 'invalid_response',
          exceptionType: error.runtimeType.toString(),
        );
        throw AuthException(
          'Réponse invalide du serveur.',
          statusCode: statusCode,
        );
      }
      logDiagnostic(
        outcome: 'network_error',
        exceptionType: error.runtimeType.toString(),
      );
      throw const AuthException(
        'Impossible de contacter le serveur. Vérifie ta connexion puis réessaie.',
        retryable: true,
      );
    }
  }

  String _errorMessage(int statusCode, String? message) {
    if (statusCode == 429) {
      return 'Trop de tentatives. Réessaie dans quelques minutes.';
    }
    if (statusCode == 401) return 'Adresse e-mail ou mot de passe incorrect.';
    if (statusCode == 403) {
      return 'Ce compte est désactivé ou son accès est refusé.';
    }

    if (statusCode == 409) {
      return 'Cette adresse e-mail est déjà utilisée.';
    }

    if (statusCode >= 500) {
      return 'Une erreur serveur est survenue. Réessaie plus tard.';
    }

    if (statusCode == 400) {
      switch (message) {
        case 'All fields are required.':
          return 'Tous les champs sont obligatoires.';
        case 'Invalid email format.':
          return 'Saisis une adresse e-mail valide.';
        case 'Password must contain at least 8 characters.':
          return 'Le mot de passe doit contenir au moins 8 caractères.';
        case 'Invalid role.':
          return 'Le rôle demandé est invalide.';
        case 'Invalid email or password.':
          return 'L’adresse e-mail ou le mot de passe est invalide.';
      }
    }

    return message ?? 'Le serveur a retourné une erreur ($statusCode).';
  }
}
