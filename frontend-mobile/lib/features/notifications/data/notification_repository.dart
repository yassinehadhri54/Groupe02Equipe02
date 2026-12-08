import 'dart:convert';

import '../../../core/network/auth_repository.dart';
import '../models/app_notification.dart';

class NotificationRepository {
  const NotificationRepository(this.authRepository);

  final AuthRepository authRepository;

  Future<List<AppNotification>> fetch() async {
    final response = await authRepository.getAuthenticated(
      '/api/notifications',
    );
    try {
      final json = jsonDecode(utf8.decode(response.bodyBytes));
      if (json is! Map || json['success'] != true || json['data'] is! List) {
        throw const FormatException();
      }
      return (json['data'] as List)
          .map((item) => AppNotification.fromJson(item as Map<String, dynamic>))
          .toList();
    } on FormatException {
      throw const AuthException('Réponse des notifications invalide.');
    } on TypeError {
      throw const AuthException('Réponse des notifications invalide.');
    }
  }

  Future<void> markRead(String id) async {
    await authRepository.putAuthenticated(
      '/api/notifications/${Uri.encodeComponent(id)}/read',
      const {},
    );
  }
}
