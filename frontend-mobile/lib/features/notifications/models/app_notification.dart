class AppNotification {
  AppNotification.fromJson(Map<String, dynamic> json)
    : id = json['id'] as String,
      type = json['type'] as String? ?? '',
      title = json['title'] as String? ?? 'Notification',
      body = json['body'] as String? ?? '',
      read = json['read'] == true,
      data = json['data'] is Map<String, dynamic>
          ? json['data'] as Map<String, dynamic>
          : const {},
      createdAt = DateTime.tryParse(json['createdAt'] as String? ?? '');

  final String id;
  final String type;
  final String title;
  final String body;
  final Map<String, dynamic> data;
  final DateTime? createdAt;
  bool read;

  String? get reservationId =>
      data['reservationId'] is String ? data['reservationId'] as String : null;
}
