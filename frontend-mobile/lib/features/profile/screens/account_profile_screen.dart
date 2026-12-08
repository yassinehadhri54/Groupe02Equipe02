import 'package:material_ui/material_ui.dart';

import '../../../core/network/auth_repository.dart';
import '../../auth/screens/password_screen.dart';
import '../data/profile_repository.dart';
import '../models/profile_data.dart';
import 'edit_profile_screen.dart';

class AccountProfileScreen extends StatefulWidget {
  const AccountProfileScreen({super.key, required this.authRepository});

  final AuthRepository authRepository;

  @override
  State<AccountProfileScreen> createState() => _AccountProfileScreenState();
}

class _AccountProfileScreenState extends State<AccountProfileScreen> {
  late final _repository = ProfileRepository(
    authRepository: widget.authRepository,
  );
  late Future<ProfileData> _profile = _repository.fetchProfile();

  void _reload() => setState(() {
    _profile = _repository.fetchProfile();
  });

  Future<void> _edit(ProfileData profile) async {
    final saved = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => EditProfileScreen(
          initialData: profile,
          profileRepository: _repository,
        ),
      ),
    );
    if (saved == true && mounted) _reload();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Mon compte')),
    body: SafeArea(
      child: FutureBuilder<ProfileData>(
        future: _profile,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (snapshot.data case final profile?) ...[
                ListTile(
                  leading: const Icon(Icons.person_outline),
                  title: Text(profile.name ?? 'Nom non renseigné'),
                  subtitle: Text(profile.email ?? 'E-mail non renseigné'),
                ),
                if (profile.phone case final phone?)
                  ListTile(
                    leading: const Icon(Icons.phone_outlined),
                    title: Text(phone),
                  ),
                FilledButton(
                  onPressed: () => _edit(profile),
                  child: const Text('Modifier le profil'),
                ),
              ] else ...[
                Text(switch (snapshot.error) {
                  AuthException(:final message) ||
                  ProfileException(:final message) => message,
                  _ => 'Impossible de charger le profil.',
                }),
                TextButton(onPressed: _reload, child: const Text('Réessayer')),
              ],
              OutlinedButton.icon(
                onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => PasswordScreen.change(
                      repository: widget.authRepository,
                    ),
                  ),
                ),
                icon: const Icon(Icons.lock_outline),
                label: const Text('Changer le mot de passe'),
              ),
            ],
          );
        },
      ),
    ),
  );
}
