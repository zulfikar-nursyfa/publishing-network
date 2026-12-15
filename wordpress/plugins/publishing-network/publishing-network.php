<?php
/**
 * Plugin Name: Publishing Network Connector
 * Description: Lets the Publishing Network dashboard publish to this site safely. Stores the dashboard's article ID on each post so retries can find an existing post instead of creating a duplicate, and exposes a status endpoint for the "Test connection" button embeds X and Instagram posts pasted on their own line, and reports clicks on phone, email and WhatsApp links to Google Analytics, tells Bing (IndexNow) about new and updated posts, and allows AI search bots in robots.txt.
 * Version: 2.4.0
 * Requires at least: 5.8
 * Author: Publishing Network
 * Update URI: __PN_DASHBOARD_URL__/api/connector/info
 *
 * Install the zip from the dashboard (Plugins → Add New Plugin → Upload Plugin). The dashboard fills in
 * its own address above when it builds the zip, and the plugin then updates itself from there.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

// The old must-use copy (1.x) loads first; running both would register everything twice.
if ( defined( 'PN_CONNECTOR_VERSION' ) ) {
	return;
}

const PN_CONNECTOR_VERSION = '2.4.0';
const PN_POSITION_META = 'pn_featured_position';
const PN_POSITION_PATTERN = '^([1-9][0-9]*):(100|[1-9]?[0-9]),(100|[1-9]?[0-9])$';
const PN_ARTICLE_META      = 'pn_article_id';
const PN_UPDATE_INFO_URL   = '__PN_DASHBOARD_URL__/api/connector/info';

// WordPress asks this filter about plugins whose Update URI points at the dashboard's host (WP 5.8+).
// WordPress caches the answer and checks about twice a day.
add_filter(
	'update_plugins_' . wp_parse_url( PN_UPDATE_INFO_URL, PHP_URL_HOST ),
	static function ( $update, $plugin_data, $plugin_file ) {
		if ( plugin_basename( __FILE__ ) !== $plugin_file ) {
			return $update;
		}
		$response = wp_remote_get( PN_UPDATE_INFO_URL, array( 'timeout' => 10 ) );
		if ( is_wp_error( $response ) || 200 !== wp_remote_retrieve_response_code( $response ) ) {
			return $update;
		}
		$info = json_decode( wp_remote_retrieve_body( $response ), true );
		if ( ! is_array( $info ) || empty( $info['version'] ) || empty( $info['package'] ) ) {
			return $update;
		}
		return array(
			'slug'       => 'publishing-network',
			'version'    => $info['version'],
			'package'    => $info['package'],
			'url'        => PN_UPDATE_INFO_URL,
		);
	},
	10,
	3
);

// Always auto-update this plugin (shown as "Auto-updates enabled" on the Plugins screen).
add_filter(
	'auto_update_plugin',
	static function ( $update, $item ) {
		return isset( $item->plugin ) && plugin_basename( __FILE__ ) === $item->plugin ? true : $update;
	},
	10,
	2
);

add_action(
	'init',
	static function () {
		register_post_meta(
			'post',
			PN_ARTICLE_META,
			array(
				'type'              => 'string',
				'single'            => true,
				'show_in_rest'      => true,
				'sanitize_callback' => 'sanitize_text_field',
				'auth_callback'     => static function () {
					return current_user_can( 'edit_posts' );
				},
			)
		);

		register_post_meta(
			'post',
			PN_POSITION_META,
			array(
				'type'              => 'string',
				'single'            => true,
				'show_in_rest'      => array( 'schema' => array( 'pattern' => '^$|' . PN_POSITION_PATTERN ) ),
				'sanitize_callback' => static function ( $value ) {
					return is_string( $value ) && preg_match( '/' . PN_POSITION_PATTERN . '/D', $value ) ? $value : '';
				},
				'auth_callback'     => static function ( $allowed, $key, $post_id ) {
					return current_user_can( 'edit_post', $post_id );
				},
			)
		);

		// Yoast SEO keeps its fields in protected post meta; registering them lets the dashboard set
		// the SEO title, meta description and focus keyphrase when it publishes.
		foreach ( array( '_yoast_wpseo_title', '_yoast_wpseo_metadesc', '_yoast_wpseo_focuskw' ) as $key ) {
			register_post_meta(
				'post',
				$key,
				array(
					'type'              => 'string',
					'single'            => true,
					'show_in_rest'      => true,
					'sanitize_callback' => 'sanitize_text_field',
					'auth_callback'     => static function () {
						return current_user_can( 'edit_posts' );
					},
				)
			);
		}
	}
);

// WordPress uses the same attachment renderer for thumbnails, logos and inline images.
// Scope styling to the featured image of this specific post, including nested template calls.
new class {
	private $thumbnails = array();

	public function __construct() {
		add_filter( 'post_thumbnail_size', array( $this, 'size' ), 99, 2 );
		add_action( 'begin_fetch_post_thumbnail_html', array( $this, 'begin' ), 10, 2 );
		add_action( 'end_fetch_post_thumbnail_html', array( $this, 'end' ) );
		add_filter( 'wp_get_attachment_image_attributes', array( $this, 'attributes' ), 99, 2 );
	}

	private function position( $post_id, $attachment_id ) {
		$value = get_post_meta( $post_id, PN_POSITION_META, true );
		if ( ! is_string( $value ) || ! preg_match( '/' . PN_POSITION_PATTERN . '/D', $value, $parts )
			|| (string) $attachment_id !== $parts[1] ) {
			return '';
		}
		return $parts[2] . '% ' . $parts[3] . '%';
	}

	public function size( $size, $post_id ) {
		if ( is_string( $size ) && 'full' !== $size && $this->position( $post_id, get_post_thumbnail_id( $post_id ) ) ) {
			// A hard-cropped derivative has already lost pixels. Let WP build an uncropped srcset.
			$sizes = wp_get_registered_image_subsizes();
			if ( ! empty( $sizes[ $size ]['crop'] ) ) {
				return 'full';
			}
		}
		return $size;
	}

	public function begin( $post_id, $attachment_id ) {
		$this->thumbnails[] = array( $attachment_id, $this->position( $post_id, $attachment_id ) );
	}

	public function end() {
		array_pop( $this->thumbnails );
	}

	public function attributes( $attr, $attachment ) {
		$current = end( $this->thumbnails );
		if ( $current && $current[1] && (int) $attachment->ID === (int) $current[0] ) {
			$style = isset( $attr['style'] ) ? rtrim( $attr['style'], ' ;' ) . ';' : '';
			$attr['style'] = $style . 'object-position:' . $current[1] . ';';
		}
		return $attr;
	}
};

// X and Instagram posts pasted on their own line in an article. WordPress no longer embeds Instagram
// (its oEmbed needs a Facebook app token); the official embed markup needs no API call for either.
add_action(
	'init',
	static function () {
		wp_embed_register_handler(
			'pn_x_post',
			'#^https?://(?:www\.|mobile\.)?(?:twitter|x)\.com/(\w{1,15})/status/(\d+)#i',
			static function ( $matches ) {
				$url = esc_url( 'https://twitter.com/' . $matches[1] . '/status/' . $matches[2] );
				return '<blockquote class="twitter-tweet"><a href="' . $url . '">' . $url . '</a></blockquote>'
					. '<script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>';
			}
		);
		wp_embed_register_handler(
			'pn_instagram_post',
			'#^https?://(?:www\.)?instagram\.com/(?:[\w.]+/)?(p|reel|tv)/([\w-]+)#i',
			static function ( $matches ) {
				$url = esc_url( 'https://www.instagram.com/' . $matches[1] . '/' . $matches[2] . '/' );
				return '<blockquote class="instagram-media" data-instgrm-permalink="' . $url . '" data-instgrm-version="14">'
					. '<a href="' . $url . '">' . $url . '</a></blockquote>'
					. '<script async src="https://www.instagram.com/embed.js"></script>';
			}
		);
	}
);

// Allow GET /wp/v2/posts?pn_article_id=<uuid> so the dashboard can reconcile before creating.
add_filter(
	'rest_post_collection_params',
	static function ( $params ) {
		$params[ PN_ARTICLE_META ] = array(
			'description' => 'Limit results to posts created for this Publishing Network article.',
			'type'        => 'string',
		);
		return $params;
	}
);

add_filter(
	'rest_post_query',
	static function ( $args, $request ) {
		$article_id = $request->get_param( PN_ARTICLE_META );
		if ( is_string( $article_id ) && '' !== $article_id ) {
			$args['meta_query']   = isset( $args['meta_query'] ) ? $args['meta_query'] : array();
			$args['meta_query'][] = array(
				'key'   => PN_ARTICLE_META,
				'value' => sanitize_text_field( $article_id ),
			);
		}
		return $args;
	},
	10,
	2
);

// Clicks on phone, email and WhatsApp links become GA4 events (contact_phone, contact_email,
// contact_whatsapp) that the dashboard's traffic sync reads. Uses the site's existing gtag
// (GA4 tag or Site Kit); with Google Tag Manager only, the event goes to the dataLayer and needs a
// GTM trigger. No link address is sent, so no phone number or email reaches Google Analytics.
add_action(
	'wp_footer',
	static function () {
		?>
<script>
document.addEventListener('click', function (event) {
	var link = event.target.closest && event.target.closest('a[href]');
	if (!link) return;
	var href = link.getAttribute('href') || '';
	var channel = /^tel:/i.test(href) ? 'phone'
		: /^mailto:/i.test(href) ? 'email'
		: /^(whatsapp:|https?:\/\/(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)\/)/i.test(href) ? 'whatsapp'
		: null;
	if (!channel) return;
	if (typeof window.gtag === 'function') window.gtag('event', 'contact_' + channel);
	else (window.dataLayer = window.dataLayer || []).push({ event: 'contact_' + channel });
}, true);
</script>
		<?php
	}
);

// IndexNow: Bing (and through it Yahoo and DuckDuckGo) is told about every post that is published or
// updated, whoever published it. The key is made on first use and served at /<key>.txt as the
// protocol requires. Nothing is sent while the site asks search engines not to index it.
function pn_indexnow_key() {
	$key = get_option( 'pn_indexnow_key' );
	if ( ! is_string( $key ) || ! preg_match( '/^[a-f0-9]{32}$/', $key ) ) {
		$key = bin2hex( random_bytes( 16 ) );
		update_option( 'pn_indexnow_key', $key, true );
	}
	return $key;
}

add_action(
	'init',
	static function () {
		$path = wp_parse_url( isset( $_SERVER['REQUEST_URI'] ) ? wp_unslash( $_SERVER['REQUEST_URI'] ) : '', PHP_URL_PATH );
		$home = rtrim( (string) wp_parse_url( home_url( '/' ), PHP_URL_PATH ), '/' );
		if ( $path === $home . '/' . pn_indexnow_key() . '.txt' ) {
			header( 'Content-Type: text/plain; charset=utf-8' );
			echo esc_html( pn_indexnow_key() );
			exit;
		}
	},
	0
);

add_action(
	'transition_post_status',
	static function ( $new_status, $old_status, $post ) {
		if ( 'publish' !== $new_status || 'post' !== $post->post_type || wp_is_post_revision( $post ) ) {
			return;
		}
		$GLOBALS['pn_indexnow_posts'][ $post->ID ] = true;
	},
	10,
	3
);

// Sent once per request, after the post and its slug are saved, without waiting for the answer.
add_action(
	'shutdown',
	static function () {
		if ( empty( $GLOBALS['pn_indexnow_posts'] ) || ! get_option( 'blog_public' ) ) {
			return;
		}
		$urls = array();
		foreach ( array_keys( $GLOBALS['pn_indexnow_posts'] ) as $id ) {
			if ( 'publish' === get_post_status( $id ) ) {
				$urls[] = get_permalink( $id );
			}
		}
		if ( ! $urls ) {
			return;
		}
		$key = pn_indexnow_key();
		wp_remote_post(
			'https://api.indexnow.org/indexnow',
			array(
				'blocking' => false,
				'timeout'  => 5,
				'headers'  => array( 'Content-Type' => 'application/json; charset=utf-8' ),
				'body'     => wp_json_encode(
					array(
						'host'        => wp_parse_url( home_url(), PHP_URL_HOST ),
						'key'         => $key,
						'keyLocation' => home_url( '/' . $key . '.txt' ),
						'urlList'     => array_values( array_unique( $urls ) ),
					)
				),
			)
		);
	}
);

// AI search bots may read the site. Only WordPress's own robots.txt is changed; a robots.txt file
// on the server, or a CDN rule that blocks bots (Cloudflare "Block AI bots"), still wins.
add_filter(
	'robots_txt',
	static function ( $output, $public ) {
		if ( ! $public ) {
			return $output;
		}
		$bots = array( 'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Perplexity-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User' );
		$rules = '';
		foreach ( $bots as $bot ) {
			$rules .= 'User-agent: ' . $bot . "\n";
		}
		return rtrim( $output ) . "\n\n" . $rules . "Disallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php\n";
	},
	PHP_INT_MAX,
	2
);

add_action(
	'rest_api_init',
	static function () {
		register_rest_route(
			'publishing-network/v1',
			'/status',
			array(
				'methods'             => 'GET',
				'permission_callback' => static function () {
					return current_user_can( 'edit_posts' );
				},
				'callback'            => static function () {
					$user = wp_get_current_user();
					return array(
						'plugin_version' => PN_CONNECTOR_VERSION,
						'featured_image_position' => true,
						'article_preview' => true,
						'managed_updates' => true,
						'wp_version'     => get_bloginfo( 'version' ),
						'site_name'      => get_bloginfo( 'name' ),
						'site_url'       => home_url(),
						'language'       => get_bloginfo( 'language' ),
						'is_rtl'         => is_rtl(),
						'timezone'       => wp_timezone_string(),
						'multisite'      => is_multisite(),
						'seo_plugin'     => defined( 'WPSEO_VERSION' ) ? 'yoast ' . WPSEO_VERSION : null,
						'indexnow'       => (bool) get_option( 'blog_public' ),
						'user'           => array(
							'id'            => $user->ID,
							'login'         => $user->user_login,
							'can_publish'   => current_user_can( 'publish_posts' ),
							'can_upload'    => current_user_can( 'upload_files' ),
						),
					);
				},
			)
		);
	}
);

require_once __DIR__ . '/preview.php';
require_once __DIR__ . '/updates.php';
