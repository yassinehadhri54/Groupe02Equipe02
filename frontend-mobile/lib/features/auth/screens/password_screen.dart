import 'package:material_ui/material_ui.dart';

import '../../../core/network/auth_repository.dart';

class PasswordScreen extends StatefulWidget {
  const PasswordScreen.forgot({
    super.key,
    required this.repository,
    this.email = '',
  }) : changing = false;

  const PasswordScreen.change({super.key, required this.repository})
    : changing = true,
      email = '';

  final AuthRepository repository;
  final bool changing;
  final String email;

  @override
  State<PasswordScreen> createState() => _PasswordScreenState();
}

class _PasswordScreenState extends State<PasswordScreen> {
  static final _emailPattern = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');
  final _form = GlobalKey<FormState>();
  late final _identity = TextEditingController(text: widget.email);
  final _password = TextEditingController();
  final _confirmation = TextEditingController();
  bool _busy = false;
  bool _sent = false;
  String? _error;

  @override
  void dispose() {
    _identity.dispose();
    _password.dispose();
    _confirmation.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy || _sent || !_form.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (widget.changing) {
        await widget.repository.changePassword(_identity.text, _password.text);
        if (!mounted) return;
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text('Mot de passe modifié.')));
        Navigator.of(context).pop();
      } else {
        await widget.repository.forgotPassword(_identity.text.trim());
        if (mounted) setState(() => _sent = true);
      }
    } on AuthException catch (error) {
      if (mounted) {
        setState(
          () => _error = switch (error.message) {
            'Current password is incorrect.' =>
              'Le mot de passe actuel est incorrect.',
            'Password is too weak.' =>
              'Le nouveau mot de passe est trop faible.',
            _ when error.statusCode == 429 =>
              'Trop de tentatives. Réessaie dans quelques minutes.',
            _ => error.message,
          },
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _field(
    TextEditingController controller,
    String label,
    String? Function(String?) validator,
  ) => TextFormField(
    controller: controller,
    decoration: InputDecoration(labelText: label),
    obscureText: true,
    keyboardType: TextInputType.visiblePassword,
    enabled: !_busy,
    validator: validator,
  );

  Widget _emailField() => TextFormField(
    key: const ValueKey('reset-email'),
    controller: _identity,
    decoration: const InputDecoration(labelText: 'Adresse e-mail'),
    keyboardType: TextInputType.emailAddress,
    textInputAction: TextInputAction.send,
    textCapitalization: TextCapitalization.none,
    autofillHints: const [AutofillHints.email],
    autocorrect: false,
    enableSuggestions: false,
    enabled: !_busy,
    onFieldSubmitted: (_) => _submit(),
    validator: (value) {
      final email = value?.trim() ?? '';
      if (email.isEmpty) return 'Indique ton adresse e-mail.';
      if (email.length > 254 || !_emailPattern.hasMatch(email)) {
        return 'Saisis une adresse e-mail valide.';
      }
      return null;
    },
  );

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: widget.changing || !_busy,
    child: Scaffold(
      appBar: AppBar(
        title: Text(
          widget.changing ? 'Changer le mot de passe' : 'Mot de passe oublié',
        ),
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 480),
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: Form(
                key: _form,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (_sent) ...[
                      Semantics(
                        liveRegion: true,
                        child: const Text(
                          'Si un compte correspond à cette adresse, un lien a été envoyé. '
                          'Vérifie ta boîte de réception et tes courriers indésirables. '
                          'Ouvre le lien dans ton navigateur, définis ton nouveau mot de passe, puis reviens à CampusSave.',
                        ),
                      ),
                      const SizedBox(height: 16),
                      FilledButton(
                        onPressed: () => Navigator.of(context).pop(),
                        child: const Text('Retour à la connexion'),
                      ),
                    ] else ...[
                      if (widget.changing) ...[
                        _field(
                          _identity,
                          'Mot de passe actuel',
                          (value) => value?.isNotEmpty == true
                              ? null
                              : 'Champ obligatoire.',
                        ),
                        const SizedBox(height: 12),
                        _field(_password, 'Nouveau mot de passe', (value) {
                          if ((value?.length ?? 0) < 8) {
                            return 'Utilise au moins 8 caractères.';
                          }
                          if (value == _identity.text) {
                            return 'Choisis un mot de passe différent.';
                          }
                          return null;
                        }),
                        const SizedBox(height: 12),
                        _field(
                          _confirmation,
                          'Confirmer le nouveau mot de passe',
                          (value) => value == _password.text
                              ? null
                              : 'Les mots de passe diffèrent.',
                        ),
                      ] else ...[
                        const Text(
                          'Indique ton adresse e-mail pour recevoir un lien de réinitialisation.',
                        ),
                        const SizedBox(height: 12),
                        _emailField(),
                      ],
                      if (_error case final message?)
                        Padding(
                          padding: const EdgeInsets.only(top: 12),
                          child: Semantics(
                            liveRegion: true,
                            child: Text(
                              message,
                              style: TextStyle(
                                color: Theme.of(context).colorScheme.error,
                              ),
                            ),
                          ),
                        ),
                      const SizedBox(height: 16),
                      FilledButton(
                        onPressed: _busy ? null : _submit,
                        child: Text(
                          widget.changing
                              ? 'Enregistrer'
                              : 'Envoyer le lien de réinitialisation',
                        ),
                      ),
                      if (_busy)
                        const LinearProgressIndicator(
                          semanticsLabel: 'Envoi en cours',
                        ),
                      if (!widget.changing)
                        TextButton(
                          onPressed: _busy
                              ? null
                              : () => Navigator.of(context).pop(),
                          child: const Text('Retour à la connexion'),
                        ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
